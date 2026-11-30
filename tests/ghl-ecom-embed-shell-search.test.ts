/**
 * Packet ghl-ecom-4 — embed shell auth/param parsing + instant search fixtures.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  buildLiveOrderSearchHaystack,
  liveOrderMatchesFilters,
  liveOrderMatchesQuery,
  maskEmail,
  maskPhone,
  parseLiveOrdersUrlFilters,
  projectHumanLines,
  ecommerceStageLabel,
  fulfillmentModeLabel,
} from "@/server/ecommerce/live-orders-lookup";
import type { EcomCrmContext, EcomLineSnapshot } from "@/server/ecommerce/ecom-order-stage";

const root = (...parts: string[]) => resolve(process.cwd(), ...parts);
const read = (...parts: string[]) => readFileSync(root(...parts), "utf8");

function fixture(overrides: {
  woo_order_id?: string;
  ghl_contact_id?: string | null;
  ghl_opportunity_id?: string | null;
  katana_so_id?: number | null;
  katana_mo_ids?: number[] | null;
  crm_context?: EcomCrmContext | null;
} = {}) {
  return {
    woo_order_id: overrides.woo_order_id ?? "10042",
    ghl_contact_id: overrides.ghl_contact_id ?? "contact-abc",
    ghl_opportunity_id: overrides.ghl_opportunity_id ?? "opp-xyz",
    katana_so_id: overrides.katana_so_id ?? 7788,
    katana_mo_ids: overrides.katana_mo_ids ?? [9001, 9002],
    crm_context: overrides.crm_context ?? {
      customerName: "Jordan Rivera",
      customerEmail: "jordan.rivera@example.com",
      customerPhone: "+14805551212",
      isVip: true,
      isTradeOrDesigner: false,
      isRepeatBuyer: true,
      swatchTags: ["Swatch Requested"],
    },
  };
}

describe("parseLiveOrdersUrlFilters", () => {
  it("reads contactId, wooOrderId, opportunityId, and q aliases", () => {
    const filters = parseLiveOrdersUrlFilters({
      contactId: "c-1",
      wooOrderId: "555",
      opportunityId: "o-9",
      q: "rivera",
      limit: "10",
    });
    expect(filters).toEqual({
      contactId: "c-1",
      wooOrderId: "555",
      opportunityId: "o-9",
      q: "rivera",
      limit: 10,
    });
  });

  it("ignores unfilled GHL merge placeholders", () => {
    const filters = parseLiveOrdersUrlFilters({
      contactId: "{{contact.id}}",
      opportunityId: "{{opportunity.id}}",
      woo_order_id: "77",
    });
    expect(filters.contactId).toBeNull();
    expect(filters.opportunityId).toBeNull();
    expect(filters.wooOrderId).toBe("77");
  });

  it("accepts URLSearchParams and clamps limit", () => {
    const params = new URLSearchParams({
      contact_id: "c-2",
      search: "mo-9001",
      limit: "999",
    });
    const filters = parseLiveOrdersUrlFilters(params);
    expect(filters.contactId).toBe("c-2");
    expect(filters.q).toBe("mo-9001");
    expect(filters.limit).toBe(100);
  });
});

describe("instant search haystack", () => {
  it("matches Woo order #, customer name/email/phone, GHL ids, Katana refs", () => {
    const row = fixture();
    expect(liveOrderMatchesQuery(row, "10042")).toBe(true);
    expect(liveOrderMatchesQuery(row, "woo-10042")).toBe(true);
    expect(liveOrderMatchesQuery(row, "Jordan")).toBe(true);
    expect(liveOrderMatchesQuery(row, "jordan.rivera@example.com")).toBe(true);
    expect(liveOrderMatchesQuery(row, "4805551212")).toBe(true);
    expect(liveOrderMatchesQuery(row, "contact-abc")).toBe(true);
    expect(liveOrderMatchesQuery(row, "opp-xyz")).toBe(true);
    expect(liveOrderMatchesQuery(row, "7788")).toBe(true);
    expect(liveOrderMatchesQuery(row, "mo-9002")).toBe(true);
    expect(liveOrderMatchesQuery(row, "nope-miss")).toBe(false);
  });

  it("supports multi-token AND matching", () => {
    const row = fixture();
    expect(liveOrderMatchesQuery(row, "jordan 10042")).toBe(true);
    expect(liveOrderMatchesQuery(row, "jordan missing")).toBe(false);
  });

  it("builds a stable haystack without raw PII dumps beyond stored CRM fields", () => {
    const haystack = buildLiveOrderSearchHaystack(fixture());
    expect(haystack).toContain("jordan rivera");
    expect(haystack).toContain("10042");
    expect(haystack).not.toContain("katana.example");
  });
});

describe("URL auto-filters", () => {
  it("intersects contact / woo / opportunity filters with q", () => {
    const row = fixture();
    expect(
      liveOrderMatchesFilters(row, {
        contactId: "contact-abc",
        wooOrderId: null,
        opportunityId: null,
        q: "rivera",
      }),
    ).toBe(true);
    expect(
      liveOrderMatchesFilters(row, {
        contactId: "other-contact",
        wooOrderId: null,
        opportunityId: null,
        q: "rivera",
      }),
    ).toBe(false);
    expect(
      liveOrderMatchesFilters(row, {
        contactId: null,
        wooOrderId: "10042",
        opportunityId: "opp-xyz",
        q: null,
      }),
    ).toBe(true);
  });
});

describe("PII masking + human lines", () => {
  it("masks email and phone for list projection", () => {
    expect(maskEmail("jordan.rivera@example.com")).toBe("jo***@example.com");
    expect(maskPhone("+14805551212")).toBe("***-***-1212");
    expect(maskEmail(null)).toBeNull();
  });

  it("strips rawMeta and opaque option hashes from line projection", () => {
    const snapshot: EcomLineSnapshot = {
      lines: [
        {
          name: "Strike Lounge Chair",
          sku: "STRIKE-CHAIR",
          qty: 2,
          finishes: {
            powder: "Matte Black",
            fabric: "abcdef0123456789abcdef0123456789",
            cushion: "Sunbrella Canvas",
          },
          rawMeta: [{ key: "secret", value: "do-not-leak" }],
        },
      ],
    };
    const lines = projectHumanLines(snapshot);
    expect(lines).toEqual([
      {
        name: "Strike Lounge Chair",
        sku: "STRIKE-CHAIR",
        qty: 2,
        finishes: {
          powder: "Matte Black",
          fabric: null,
          cushion: "Sunbrella Canvas",
        },
      },
    ]);
    expect(JSON.stringify(lines)).not.toContain("do-not-leak");
    expect(JSON.stringify(lines)).not.toContain("rawMeta");
  });
});

describe("labels", () => {
  it("maps stages and fulfillment modes for pills", () => {
    expect(ecommerceStageLabel("in_production")).toBe("In Production");
    expect(fulfillmentModeLabel("FEDEX_LTL")).toBe("FedEx LTL");
    expect(fulfillmentModeLabel("FACTORY_DELIVERY_TEAM")).toBe(
      "Factory Delivery Team",
    );
    expect(fulfillmentModeLabel("SCOTTSDALE_PICKUP")).toBe("Scottsdale Pickup");
    expect(fulfillmentModeLabel("SOLANA_BEACH_PICKUP")).toBe("Solana Beach Pickup");
  });
});

describe("embed shell wiring (smoke)", () => {
  it("page uses order-desk getPimSession auth — not master-catalog executive gate", () => {
    const page = read("src/app/embed/orders/page.tsx");
    expect(page).toContain("getPimSession");
    expect(page).toContain("live-orders-unauthorized");
    expect(page).not.toContain("ExecutiveAuthGate");
    expect(page).not.toContain("assertExecutive");
  });

  it("API route authorizes via authorizeEmbedRequest and is GET-only lookup", () => {
    const route = read("src/app/api/embed/orders/route.ts");
    expect(route).toContain("authorizeEmbedRequest");
    expect(route).toContain("lookupLiveOrders");
    expect(route).toContain("live-orders-query");
    expect(route).toContain("export async function GET");
    expect(route).not.toContain("export async function POST");
    expect(route).not.toContain("export async function PUT");
    expect(route).not.toContain("export async function DELETE");
  });

  it("keeps DB lookup server-only (client imports pure helpers only)", () => {
    const lookup = read("src/server/ecommerce/live-orders-lookup.ts");
    expect(lookup).not.toContain("getDb");
    expect(lookup).not.toContain("from \"drizzle-orm\"");
    const query = read("src/server/ecommerce/live-orders-query.ts");
    expect(query).toContain("getDb");
    expect(query).toContain("lookupLiveOrders");
  });

  it("portal exposes instant search + status pills + needs attention", () => {
    const portal = read("src/app/embed/orders/LiveOrdersPortal.tsx");
    expect(portal).toContain("live-orders-search");
    expect(portal).toContain("Needs Attention");
    expect(portal).toContain("/api/embed/orders");
    expect(portal).not.toContain("katana.me");
    expect(portal).not.toContain("app.katanamrp.com");
  });

  it("crm_context carries denormalized customer search fields", () => {
    const stage = read("src/server/ecommerce/ecom-order-stage.ts");
    expect(stage).toContain("customerName?");
    expect(stage).toContain("customerEmail?");
    expect(stage).toContain("customerPhone?");
    const upsert = read("src/server/ghl/ecom-order-upsert.ts");
    expect(upsert).toContain("customerName");
    expect(upsert).toContain("customerEmail: email");
    expect(upsert).toContain("customerPhone: phoneE164");
  });
});

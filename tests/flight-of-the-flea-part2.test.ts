import { describe, expect, it, vi } from "vitest";
import {
  RATE_ID_FEDEX_LTL,
  RATE_LABEL_FEDEX_LTL,
  QUOTE_CACHE_TTL_MS,
  buildPalletSignature,
  buildPickupRates,
  buildShippingQuoteCacheKey,
  buildWooCheckoutQuote,
  createShippingQuoteCache,
  type CatalogDimRow,
} from "@/server/shipping/woo-checkout-quote";
import {
  humanizeFinishLabel,
  resolveOrderFinishDisplayName,
} from "@/server/ecommerce/live-orders-cockpit";
import { projectLiveOrderDetail } from "@/server/ecommerce/live-orders-lookup";
import {
  buildCheckoutPhoneDiscrepancyNote,
  buildCrmContextFromContact,
  buildHumanLineSnapshot,
  detectCheckoutPhoneDiscrepancy,
  upsertWooPaidOrderToGhl,
  type GhlHttp,
} from "@/server/ghl/ecom-order-upsert";
import {
  CANARY_KATANA_RM_FAB_VARIANT_ID,
  CANARY_KATANA_RM_PWD_VARIANT_ID,
  CANARY_PRODUCT_NAME,
  CANARY_SKU,
  ensureCanaryInKatana,
} from "@/../scripts/ops/option-a-canary-runner";
import type { WooOrderWebhook } from "@/server/woocommerce/ingress.schema";

function sampleDim(sku: string): CatalogDimRow {
  return {
    globalSku: sku,
    lengthIn: 34,
    widthIn: 34,
    heightIn: 31,
    weightLb: 45,
    shipMode: "ltl",
    ltlClass: "175",
    stackable: false,
  };
}

function mockFedExFetch(rateAmount: number) {
  let rateCalls = 0;
  const fetchFn = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("zippopotam.us")) {
      return new Response(
        JSON.stringify({
          "post code": "92887",
          places: [{ "place name": "Yorba Linda", "state abbreviation": "CA" }],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    if (url.includes("token")) {
      return new Response(
        JSON.stringify({ access_token: "test-tok", expires_in: 3600 }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    if (url.includes("/getRateQuote") || url.includes("/rates/quotes")) {
      rateCalls += 1;
      return new Response(
        JSON.stringify({
          output: {
            rateReplyDetails: [
              {
                serviceType: "FEDEX_FREIGHT_ECONOMY",
                ratedShipmentDetails: [{ totalNetCharge: rateAmount, currency: "USD" }],
                commit: { transitDays: { description: "TWO_DAYS" } },
              },
            ],
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    throw new Error(`Unexpected URL in mockFedExFetch: ${url}`);
  });
  return { fetchFn, getRateCalls: () => rateCalls };
}

describe("Flight of the Flea Part 2 — Shipping quote cache, HTML entity polish & 50-state TaxJar LTL taxability", () => {
  it("eliminates & HTML entities in LTL label and Will Call pickupNote, and sets FedEx LTL taxable=true (TaxJar governed)", async () => {
    expect(RATE_LABEL_FEDEX_LTL).toBe(
      "FedEx LTL Curbside Freight (Residential and Liftgate Included)",
    );
    expect(RATE_LABEL_FEDEX_LTL).not.toContain("&");

    const pickup = buildPickupRates();
    expect(String(pickup[0]?.meta.pickupNote)).toContain("fabrication and inspection");
    expect(String(pickup[0]?.meta.pickupNote)).not.toContain("&");

    const quote = await buildWooCheckoutQuote(
      {
        destination: { postcode: "92887", state: "CA", city: "Yorba Linda", residential: true },
        items: [{ sku: "FIN-TST-CANARY-01", quantity: 1 }],
      },
      {
        resolveAliases: async (skus) => new Map(skus.map((s) => [s, s])),
        loadDims: async () => new Map([["FIN-TST-CANARY-01", sampleDim("FIN-TST-CANARY-01")]]),
        forceFallback: true,
      },
    );
    const ltl = quote.rates.find((r) => r.id === RATE_ID_FEDEX_LTL)!;
    expect(ltl.taxable).toBe(true);
    expect(ltl.label).not.toContain("&");
  });

  it("caches verified live FedEx LTL quotes for 15 minutes keyed by originZip+destZip+residential+palletSignature and honors nocache", async () => {
    const cache = createShippingQuoteCache();
    let nowMs = 1_700_000_000_000;
    const { fetchFn, getRateCalls } = mockFedExFetch(339.03);
    const fedexDeps = {
      fetch: fetchFn as unknown as typeof fetch,
      env: {
        FEDEX_CLIENT_ID: "cid-cache-test",
        FEDEX_CLIENT_SECRET: "csec-cache-test",
        FEDEX_FREIGHT_ACCOUNT_NUMBER: "acct123",
        FEDEX_FREIGHT_API_BASE: "https://api.ltl.tech",
        FEDEX_FREIGHT_ENV: "production",
      },
    };
    const baseDeps = {
      resolveAliases: async (skus: string[]) => new Map(skus.map((s) => [s, s])),
      loadDims: async () => new Map([["FIN-TST-CANARY-01", sampleDim("FIN-TST-CANARY-01")]]),
      fedex: fedexDeps,
      cache,
      useCache: true,
      now: () => nowMs,
      originZip: "85043",
    };

    const req = {
      destination: { postcode: "92887", state: "CA", city: "Yorba Linda", residential: true },
      items: [{ sku: "FIN-TST-CANARY-01", quantity: 1 }],
    };

    const first = await buildWooCheckoutQuote(req, baseDeps);
    expect(first.cacheHit).toBe(false);
    expect(getRateCalls()).toBe(1);
    const ltl1 = first.rates.find((r) => r.id === RATE_ID_FEDEX_LTL)!;
    expect(ltl1.rateSource).toBe("fedex_ltl_live");
    expect(ltl1.taxable).toBe(true);

    // Repeat within 15 minutes → instant cache HIT without calling FedEx again
    nowMs += 60_000;
    const second = await buildWooCheckoutQuote(req, baseDeps);
    expect(second.cacheHit).toBe(true);
    expect(getRateCalls()).toBe(1);
    expect(second.rates.find((r) => r.id === RATE_ID_FEDEX_LTL)!.cost).toBe(ltl1.cost);

    // nocache=true bypasses cache and hits FedEx again
    const bypassed = await buildWooCheckoutQuote(req, { ...baseDeps, nocache: true });
    expect(bypassed.cacheHit).toBe(false);
    expect(getRateCalls()).toBe(2);

    // After 15-minute TTL expires → cache miss and refreshes
    nowMs += QUOTE_CACHE_TTL_MS + 1;
    const expired = await buildWooCheckoutQuote(req, baseDeps);
    expect(expired.cacheHit).toBe(false);
    expect(getRateCalls()).toBe(3);

    // Key uniqueness check: residential vs commercial produces distinct keys
    const keyRes = buildShippingQuoteCacheKey({
      originZip: "85043",
      destZip: "92887",
      residential: true,
      pallets: first.palletSummary.pallets,
      fedexEnvironment: "production",
    });
    const keyCom = buildShippingQuoteCacheKey({
      originZip: "85043",
      destZip: "92887",
      residential: false,
      pallets: first.palletSummary.pallets,
      fedexEnvironment: "production",
    });
    expect(keyRes).not.toBe(keyCom);
    // Packet 1.1: 34×34×31 club unit → 48×48×38 skid (+50 lb tare), density-classed.
    expect(buildPalletSignature(first.palletSummary.pallets)).toContain("48x48x38:95:250");
  });
});

describe("Flight of the Flea Part 2 — FAB-ACT-ASH label & checkoutPhoneDiffersFromCrm", () => {
  it("resolves FAB-ACT-ASH cleanly to Canvas Cast Slate in line_snapshot and cockpit", () => {
    expect(resolveOrderFinishDisplayName("FAB-ACT-ASH")).toBe("Canvas Cast Slate");
    expect(humanizeFinishLabel("FAB-ACT-ASH")).toBe("Canvas Cast Slate");
    expect(resolveOrderFinishDisplayName("PWD-BLACK")).toBe("Black");

    const order: WooOrderWebhook = {
      id: 99001,
      status: "processing",
      currency: "USD",
      total: "435.03",
      billing: {
        first_name: "Rob",
        last_name: "Test",
        email: "r***@gmail.com",
        phone: "714-555-2493",
      },
      shipping: {},
      line_items: [
        {
          id: 1,
          product_id: 30724,
          name: CANARY_PRODUCT_NAME,
          sku: CANARY_SKU,
          quantity: 1,
          meta_data: [
            { key: "_ccpatio_frame_sku", value: "PWD-BLACK" },
            { key: "_ccpatio_fabric_sku", value: "FAB-ACT-ASH" },
          ],
        },
      ],
      shipping_lines: [],
      meta_data: [],
    };
    const snap = buildHumanLineSnapshot(order);
    expect(snap.lines[0]?.finishes?.powder_coat).toBe("Black");
    expect(snap.lines[0]?.finishes?.fabric).toBe("Canvas Cast Slate");
    expect(JSON.stringify(snap.lines[0]?.finishes)).not.toContain("FAB-ACT-ASH");
  });

  it("preserves existing GHL contact phone, flags checkoutPhoneDiffersFromCrm, and posts concierge note", async () => {
    expect(detectCheckoutPhoneDiscrepancy("+17145550288", "714-555-2493")).toBe(true);
    expect(detectCheckoutPhoneDiscrepancy("+17145552493", "(714) 555-2493")).toBe(false);

    const ctx = buildCrmContextFromContact({
      tags: ["E-Commerce"],
      isRepeatBuyer: true,
      customerPhone: "+17145552493",
      crmPhone: "+17145550288",
      checkoutPhoneDiffersFromCrm: true,
    });
    expect(ctx.checkoutPhoneDiffersFromCrm).toBe(true);
    expect(ctx.crmPhone).toBe("+17145550288");

    const detail = projectLiveOrderDetail({
      id: "m-1",
      woo_order_id: "99001",
      ecommerce_stage: "order_paid",
      fulfillment_mode: "FEDEX_LTL",
      needs_attention_at: null,
      ghl_contact_id: "C-1",
      ghl_opportunity_id: "O-1",
      katana_so_id: null,
      katana_mo_ids: null,
      crm_context: ctx,
      promised_by: null,
      updated_at: new Date().toISOString(),
    });
    expect(detail.crmBadges.checkoutPhoneDiffersFromCrm).toBe(true);
    expect(detail.crmBadges.crmPhoneMasked).toBe("***-***-0288");

    const postedNotes: string[] = [];
    const putCalls: Array<{ path: string; body: unknown }> = [];
    const http: GhlHttp = {
      get: vi.fn(async (path: string) => {
        if (path.startsWith("/contacts/?")) {
          return {
            ok: true as const,
            status: 200,
            body: {
              contacts: [
                {
                  id: "C-EXISTING",
                  email: "buyer@example.com",
                  phone: "+17145550288",
                  firstName: "Rob",
                  lastName: "Buyer",
                  name: "Rob Buyer",
                  source: "showroom",
                  tags: ["existing-tag"],
                },
              ],
            },
          };
        }
        return { ok: true as const, status: 200, body: { opportunities: [] } };
      }) as unknown as GhlHttp["get"],
      post: vi.fn(async (path: string, body: unknown) => {
        if (path.includes("/notes")) {
          postedNotes.push(String((body as { body?: string })?.body ?? ""));
        }
        if (path === "/opportunities/") {
          return { ok: true as const, status: 200, body: { opportunity: { id: "OPP-1" } } };
        }
        return { ok: true as const, status: 200, body: { ok: true } };
      }) as unknown as GhlHttp["post"],
      put: vi.fn(async (path: string, body: unknown) => {
        putCalls.push({ path, body });
        return { ok: true as const, status: 200, body: { ok: true } };
      }) as unknown as GhlHttp["put"],
    };

    const fakeDb = {
      insert: () => ({
        values: () => ({
          onConflictDoUpdate: () => ({
            returning: async () => [{ id: "mirror-1" }],
          }),
        }),
      }),
    } as unknown as Parameters<typeof upsertWooPaidOrderToGhl>[1] extends infer D
      ? D extends { db?: infer DB }
        ? DB
        : never
      : never;

    const prevTok = process.env.GHL_PRIVATE_INTEGRATION_TOKEN;
    const prevLoc = process.env.GHL_LOCATION_ID;
    process.env.GHL_PRIVATE_INTEGRATION_TOKEN = "test-tok";
    process.env.GHL_LOCATION_ID = "loc-1";
    try {
      const res = await upsertWooPaidOrderToGhl(
        {
          id: 99002,
          status: "processing",
          currency: "USD",
          total: "435.03",
          billing: {
            first_name: "Rob",
            last_name: "Buyer",
            email: "buyer@example.com",
            phone: "714-555-2493",
          },
          shipping: {},
          line_items: [
            {
              id: 1,
              product_id: 30724,
              name: CANARY_PRODUCT_NAME,
              sku: CANARY_SKU,
              quantity: 1,
              meta_data: [{ key: "_ccpatio_fabric_sku", value: "FAB-ACT-ASH" }],
            },
          ],
          shipping_lines: [{ method_id: RATE_ID_FEDEX_LTL, method_title: RATE_LABEL_FEDEX_LTL }],
          meta_data: [],
        },
        {
          db: fakeDb,
          http,
          getMode: () => "live",
          countPriorOrdersForContact: async () => 1,
          env: {
            GHL_ECOM_PIPELINE_ID: "pipe-1",
            GHL_ECOM_STAGE_ID_ORDER_PAID: "stage-1",
          },
        },
      );

      expect(res.contactAction).toBe("reuse");
      // Existing CRM phone must NEVER be overwritten via PUT /contacts/...
      expect(putCalls.some((c) => c.path.startsWith("/contacts/"))).toBe(false);
      expect(res.payload.crmContext.checkoutPhoneDiffersFromCrm).toBe(true);
      expect(res.payload.crmContext.crmPhone).toBe("+17145550288");
      expect(res.payload.crmContext.customerPhone).toBe("+17145552493");
      expect(res.payload.lineSnapshot.lines[0]?.finishes?.fabric).toBe("Canvas Cast Slate");
      expect(postedNotes).toHaveLength(1);
      expect(postedNotes[0]).toContain(
        buildCheckoutPhoneDiscrepancyNote({
          wooOrderId: 99002,
          checkoutPhone: "+17145552493",
          crmPhone: "+17145550288",
        }),
      );
    } finally {
      process.env.GHL_PRIVATE_INTEGRATION_TOKEN = prevTok;
      process.env.GHL_LOCATION_ID = prevLoc;
    }
  });
});

describe("Flight of the Flea Part 2 — ensureCanaryInKatana provisioning", () => {
  it("creates producible FIN-TST-CANARY-01 product + minimal generic BOM when absent, and updates idempotently when present", async () => {
    const calls: Array<{ path: string; method?: string; body?: unknown }> = [];
    const recipeCalls: Array<{
      variantId: number;
      rows: Array<{ ingredientVariantId: number; quantity: number; notes?: string }>;
    }> = [];

    const created = await ensureCanaryInKatana({
      findVariantBySku: async () => null,
      katanaFetch: (async (path: string, opts?: { method?: string; body?: unknown }) => {
        calls.push({ path, method: opts?.method, body: opts?.body });
        return { data: { id: 7001, variants: [{ id: 8001, sku: CANARY_SKU }] } };
      }) as unknown as typeof import("@/lib/katana").katanaFetch,
      replaceKatanaVariantRecipe: async (variantId, rows) => {
        recipeCalls.push({ variantId, rows });
        return "bom_rows";
      },
    });

    expect(created.action).toBe("created");
    expect(created.katanaProductId).toBe(7001);
    expect(created.katanaVariantId).toBe(8001);
    expect(created.recipeIngredientVariantIds).toEqual([
      CANARY_KATANA_RM_PWD_VARIANT_ID,
      CANARY_KATANA_RM_FAB_VARIANT_ID,
    ]);
    expect(calls[0]?.path).toBe("/products");
    expect((calls[0]?.body as Record<string, unknown>)?.is_producible).toBe(true);
    expect(recipeCalls[0]?.variantId).toBe(8001);

    const updated = await ensureCanaryInKatana({
      findVariantBySku: async () => ({
        id: 8001,
        sku: CANARY_SKU,
        product_id: 7001,
        material_id: null,
        type: "product",
        sales_price: 1,
        purchase_price: null,
        deleted_at: null,
      }),
      katanaFetch: (async (path: string, opts?: { method?: string; body?: unknown }) => {
        calls.push({ path, method: opts?.method, body: opts?.body });
        return { data: { id: 7001 } };
      }) as unknown as typeof import("@/lib/katana").katanaFetch,
      replaceKatanaVariantRecipe: async () => "bom_rows",
    });
    expect(updated.action).toBe("updated");
    expect(updated.katanaProductId).toBe(7001);
    expect(updated.katanaVariantId).toBe(8001);
  });
});

describe("Flight of the Flea Part 2 — Katana MO listing sales_order_id filter guard", () => {
  it("passes is_linked_to_sales_order=true and filters strictly to matching sales_order_id", async () => {
    const { listKatanaManufacturingOrderNodesForSalesOrder } = await import("@/lib/katana");
    const requestedUrls: string[] = [];
    const prevFetch = globalThis.fetch;
    const prevKey = process.env.KATANA_API_KEY;
    process.env.KATANA_API_KEY = "test-katana-key";
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      requestedUrls.push(String(input));
      return new Response(
        JSON.stringify({
          data: [
            { id: 101, order_no: "WOO-30735", sales_order_id: 56536210, sales_order_row_id: 1 },
            { id: 102, order_no: "1875C13", sales_order_id: null, sales_order_row_id: null },
            { id: 103, order_no: "WOO-99999", sales_order_id: 99999999, sales_order_row_id: 2 },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }) as unknown as typeof fetch;
    try {
      const nodes = await listKatanaManufacturingOrderNodesForSalesOrder(56536210);
      expect(requestedUrls[0]).toContain("is_linked_to_sales_order=true");
      expect(requestedUrls[0]).toContain("sales_order_id=56536210");
      expect(nodes.map((n) => n.id)).toEqual([101]);
    } finally {
      globalThis.fetch = prevFetch;
      process.env.KATANA_API_KEY = prevKey;
    }
  });
});

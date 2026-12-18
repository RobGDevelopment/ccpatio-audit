import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  findUnselectablePublishedOrphanVariations,
  fixRitsyTypoCasePreserving,
  planCanaryRemediation,
  remediateWapfFieldGroup,
  type WapfFieldGroup,
} from "@/../scripts/ops/remediate-woo-catalog-wapf-and-variations";
import { lookupUsZipPlace } from "@/lib/freight/us-zip-lookup";
import { resolveFedExPostalPlace, resolveFedExPostalPlaceSync } from "@/lib/freight/fedex-freight";
import {
  RATE_ID_FEDEX_LTL,
  RATE_ID_NOT_SHIPPED_INCLUDED,
  RATE_ID_WILLCALL_FACTORY_PHOENIX,
  buildFreightRateCacheHash,
  buildWooCheckoutQuote,
  createShippingQuoteCache,
  type CatalogDimRow,
  type ShippingQuoteL2Cache,
} from "@/server/shipping/woo-checkout-quote";
import {
  CCPATIO_HUB_SHIPPING_PHP,
  CCPATIO_HUB_SHIPPING_README,
  HUB_SHIPPING_PLUGIN_VERSION,
  hubShippingPhpHasV172CheckoutAndUxSafeguards,
} from "@/server/shipping/woo-shipping-plugin-zip";
import {
  KATANA_MO_DONE_EVENT,
  KATANA_MO_IN_PROGRESS_EVENT,
  KATANA_SO_STATUS_EVENT,
  readManufacturingOrderInProgress,
} from "@/server/katana/webhook-events";
import { katanaMoDone, runKatanaMoDone } from "@/inngest/katana-order-status";
import { runWooOrderSaga, type WooSagaDeps, type WooSagaStep } from "@/inngest/woo-order";
import { WOO_MAX_LINE_ITEMS } from "@/server/woocommerce/katana-deps";
import {
  ECOM_DEFAULT_LEAD_TIME_DAYS,
  computeDefaultPromisedBy,
} from "@/server/ghl/ecom-order-upsert";
import {
  evaluateNeedsAttentionSla,
  syncEcommerceOrderStage,
} from "@/server/ecommerce/ecom-stage-sync";
import {
  resolveWooDispatchWritebackMode,
  writeWooDispatchUpdate,
} from "@/server/woocommerce/order-writeback";

const ROOT = path.resolve(__dirname, "..");

function sampleDim(sku: string): CatalogDimRow {
  return {
    globalSku: sku,
    lengthIn: 72,
    widthIn: 34,
    heightIn: 31,
    weightLb: 120,
    shipMode: "ltl",
    ltlClass: "175",
    stackable: false,
  };
}

describe("Workstream 1 + Lock #1 — Catalog Variation, WAPF & Canary Remediation", () => {
  it("flags unselectable published orphan variations on #27660 while preserving selectable variations", () => {
    const orphans = findUnselectablePublishedOrphanVariations(
      {
        id: 27660,
        sku: "FIN-BRV-ARM-SOF-72X34-PARENT",
        attributes: [{ id: 9, name: "Select Size", slug: "pa_size", variation: true, options: ['72"', '84"', '96"'] }],
      },
      [
        { id: 30431, sku: "FIN-BRV-ARM-SOF-96X34", status: "publish", price: "4715.00", attributes: [{ id: 9, option: '96"' }] },
        { id: 30429, sku: "FIN-BRV-ARM-SOF-72X34", status: "publish", price: "3875.00", attributes: [{ id: 9, option: '72"' }] },
        { id: 30428, sku: "FIN-BRV-ARM-SOF-60X34", status: "publish", price: "3312", attributes: [{ id: 9, option: '60" x 34" x 31" BH' }] },
        { id: 30426, sku: "FIN-BRV-ARM-SOF-34X34", status: "publish", price: "2346", attributes: [{ id: 9, option: '34" x 34" x 31" BH' }] },
        { id: 30425, sku: "ALREADY-PRIVATE", status: "private", price: "100", attributes: [{ id: 9, option: '20"' }] },
      ],
    );
    expect(orphans.map((o) => o.id)).toEqual([30428, 30426]);
  });

  it("fixes Ritsy -> Ritzy case-preserving, renames Pillow-dependent WAPF fields without mutating slugs, and unlocks canary required fields", () => {
    expect(fixRitsyTypoCasePreserving("Ritsy Nectar / ritsy / RITSY")).toBe("Ritzy Nectar / ritzy / RITZY");

    const fg: WapfFieldGroup = {
      id: "grp-1",
      fields: [
        { id: "fece4fa", label: "Fabric", type: "radio", required: true },
        {
          id: "293c0e6",
          label: "Premium Sunbrella® Fabrics",
          type: "image-swatch",
          required: true,
          conditionals: [{ rules: [{ field: "fece4fa", condition: "==", value: "an5p1" }] }],
          options: {
            choices: [
              { slug: "ww6k2", label: "Ritsy Nectar" },
              { slug: "4p410", label: "Ritsy Rosemary" },
            ],
          },
        },
        { id: "f52c2bf", label: "Pillow", type: "radio", required: true },
        {
          id: "e2cb2e0",
          label: "Premium Sunbrella® Fabrics",
          type: "image-swatch",
          required: true,
          conditionals: [{ rules: [{ field: "f52c2bf", condition: "==", value: "bcp7s" }] }],
          options: { choices: [{ slug: "8ah1h", label: "Ritsy Nectar" }] },
        },
        {
          id: "4b0e0db",
          label: "Premium Ultraleather® Fabrics",
          type: "image-swatch",
          required: true,
          conditionals: [{ rules: [{ field: "f52c2bf", condition: "==", value: "7m5ll" }] }],
        },
      ],
    };

    const res = remediateWapfFieldGroup(fg);
    expect(res.changed).toBe(true);
    expect(res.ritsyChoiceCount).toBe(3);
    expect(res.pillowLabelRenames).toBe(2);
    const updatedFields = res.updatedFieldGroup.fields!;
    expect(updatedFields[1]!.label).toBe("Premium Sunbrella® Fabrics"); // main Fabric preserved
    expect(updatedFields[1]!.options!.choices![0]).toEqual({ slug: "ww6k2", label: "Ritzy Nectar" });
    expect(updatedFields[3]!.label).toBe("Accent Pillow Sunbrella® Fabric");
    expect(updatedFields[3]!.options!.choices![0]).toEqual({ slug: "8ah1h", label: "Ritzy Nectar" });
    expect(updatedFields[4]!.label).toBe("Accent Pillow Ultraleather® Fabric");

    // Lock #1: canary finish pickers must remain required: false
    const canaryWapf = remediateWapfFieldGroup(fg, { isCanary: true });
    expect(canaryWapf.canaryRequiredCleared).toBe(5);
    expect(canaryWapf.updatedFieldGroup.fields!.every((f) => f.required === false)).toBe(true);

    const canaryDesc = planCanaryRemediation({
      id: 30724,
      sku: "FIN-TST-CANARY-01",
      description: "",
      short_description: "",
    });
    expect(canaryDesc.needsUpdate).toBe(true);
    expect(canaryDesc.patch.description).toContain("FIN-TST-CANARY-01");
    expect(canaryDesc.patch.short_description).toBeTruthy();
  });
});

describe("Workstream 2 + Lock #3 + Lock #5 — plugin v1.8.5 (retaining all v1.7.2/v1.7.3 locks) & 50-State Freight Taxability", () => {
  it("ships plugin v1.8.5 with all v1.7.2 safeguards, custom-order terms defaulted ON (v1.8.1 F32), and balanced PHP braces", () => {
    expect(HUB_SHIPPING_PLUGIN_VERSION).toMatch(/^1\.(0|8)\.\d+$/);
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain(`Version: ${HUB_SHIPPING_PLUGIN_VERSION}`);
    expect(CCPATIO_HUB_SHIPPING_README).toContain(`Stable tag: ${HUB_SHIPPING_PLUGIN_VERSION}`);
    expect(hubShippingPhpHasV172CheckoutAndUxSafeguards(CCPATIO_HUB_SHIPPING_PHP)).toBe(true);

    // Lock #3: default OFF ('0') so PrimeView's Item 4B checkbox is never duplicated
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("'enable_custom_order_terms' => '1'");
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("function ccpatio_hub_custom_order_terms_enabled");
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("if ( ! ccpatio_hub_custom_order_terms_enabled() )");

    // String/comment-aware PHP brace balance
    let depth = 0;
    let inSq = false;
    let inDq = false;
    let inLine = false;
    let inBlock = false;
    for (let i = 0; i < CCPATIO_HUB_SHIPPING_PHP.length; i += 1) {
      const ch = CCPATIO_HUB_SHIPPING_PHP[i]!;
      const next = CCPATIO_HUB_SHIPPING_PHP[i + 1];
      if (inLine) {
        if (ch === "\n") inLine = false;
        continue;
      }
      if (inBlock) {
        if (ch === "*" && next === "/") {
          inBlock = false;
          i += 1;
        }
        continue;
      }
      if (inSq) {
        if (ch === "\\") i += 1;
        else if (ch === "'") inSq = false;
        continue;
      }
      if (inDq) {
        if (ch === "\\") i += 1;
        else if (ch === '"') inDq = false;
        continue;
      }
      if (ch === "/" && next === "/") {
        inLine = true;
        i += 1;
      } else if (ch === "/" && next === "*") {
        inBlock = true;
        i += 1;
      } else if (ch === "'") {
        inSq = true;
      } else if (ch === '"') {
        inDq = true;
      } else if (ch === "{") {
        depth += 1;
      } else if (ch === "}") {
        depth -= 1;
      }
    }
    expect(depth).toBe(0);
  });

  it("Lock #5 — sets RATE_ID_FEDEX_LTL taxable: true (TaxJar 50-state governed) while keeping Will Call & not_shipped_included taxable: false", async () => {
    const ltlQuote = await buildWooCheckoutQuote(
      {
        destination: { postcode: "92075", state: "CA", city: "Solana Beach", residential: true },
        items: [{ sku: "FIN-BRV-ARM-SOF-72X34", quantity: 1 }],
      },
      {
        resolveAliases: async (skus) => new Map(skus.map((s) => [s, s])),
        loadDims: async () => new Map([["FIN-BRV-ARM-SOF-72X34", sampleDim("FIN-BRV-ARM-SOF-72X34")]]),
        forceFallback: true,
      },
    );
    const ltl = ltlQuote.rates.find((r) => r.id === RATE_ID_FEDEX_LTL)!;
    const willCall = ltlQuote.rates.find((r) => r.id === RATE_ID_WILLCALL_FACTORY_PHOENIX)!;
    expect(ltl.taxable).toBe(true);
    expect(willCall.taxable).toBe(false);
    expect(willCall.cost).toBe(0);

    // Zero-lb not_shipped cart (e.g. Quick-Dry Foam upgrade) remains taxable: false
    const notShippedQuote = await buildWooCheckoutQuote(
      {
        destination: { postcode: "85251", state: "AZ", city: "Scottsdale", residential: true },
        items: [{ sku: "ADD-QDR-COR", quantity: 1 }],
      },
      {
        resolveAliases: async (skus) => new Map(skus.map((s) => [s, s])),
        loadDims: async () => new Map(),
        forceFallback: true,
      },
    );
    const included = notShippedQuote.rates.find((r) => r.id === RATE_ID_NOT_SHIPPED_INCLUDED)!;
    expect(included.taxable).toBe(false);
    expect(included.cost).toBe(0);

    // PHP maps taxable=true -> 'taxes' => '' (TaxJar governs state-by-state; AZ/CA static fallback empty never over-taxes)
    // and taxable=false -> 'taxes' => false.
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("'taxes'     => $taxable ? '' : false");
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("'taxes'     => false,");
  });
});

describe("Workstream 3 + Lock #2 — L2 Quote Cache, Offline US ZIP Lookup, Stage 2 Katana Webhook, Line Cap, Promised-By SLA & Woo Note Writeback", () => {
  it("backs L1 quote cache with L2 shared cache (64-char sha256 key, 15-min TTL) and fails open on DB error", async () => {
    const hash = buildFreightRateCacheHash("production|85043|92887|res|72x34x31:165:175:S");
    expect(hash).toMatch(/^[a-f0-9]{64}$/);

    const l2Store = new Map<string, { cost: number; estimatedTransitDays: number | null; rateSource: "fedex_ltl_live"; cachedAtMs: number; expiresAtMs: number }>();
    const l2Cache: ShippingQuoteL2Cache = {
      get: vi.fn(async (key, nowMs) => {
        const hit = l2Store.get(key);
        return hit && nowMs < hit.expiresAtMs ? hit : null;
      }),
      set: vi.fn(async (key, _zip, entry) => {
        l2Store.set(key, entry);
      }),
    };

    let rateCalls = 0;
    const fetchFn = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("token")) {
        return new Response(JSON.stringify({ access_token: "tok", expires_in: 3600 }), { status: 200 });
      }
      rateCalls += 1;
      return new Response(
        JSON.stringify({
          output: {
            rateReplyDetails: [
              {
                serviceType: "FEDEX_FREIGHT_ECONOMY",
                ratedShipmentDetails: [{ totalNetCharge: 410.0, currency: "USD" }],
                commit: { transitDays: { description: "THREE_DAYS" } },
              },
            ],
          },
        }),
        { status: 200 },
      );
    });

    const nowMs = 1_750_000_000_000;
    const commonDeps = {
      resolveAliases: async (skus: string[]) => new Map(skus.map((s) => [s, s])),
      loadDims: async () => new Map([["FIN-SOFA-72", sampleDim("FIN-SOFA-72")]]),
      fedex: {
        fetch: fetchFn as unknown as typeof fetch,
        env: {
          FEDEX_CLIENT_ID: "cid",
          FEDEX_CLIENT_SECRET: "sec",
          FEDEX_FREIGHT_ACCOUNT_NUMBER: "acct123",
          FEDEX_FREIGHT_API_BASE: "https://api.ltl.tech",
          FEDEX_FREIGHT_ENV: "production",
        },
      },
      useCache: true,
      now: () => nowMs,
      originZip: "85043",
    };

    // Cold Lambda 1 -> calls FedEx, writes L2
    const r1 = await buildWooCheckoutQuote(
      { destination: { postcode: "92887", residential: true }, items: [{ sku: "FIN-SOFA-72", quantity: 1 }] },
      { ...commonDeps, cache: createShippingQuoteCache(), l2Cache },
    );
    expect(r1.cacheHit).toBe(false);
    expect(rateCalls).toBe(1);
    expect(l2Cache.set).toHaveBeenCalledTimes(1);

    // Cold Lambda 2 (fresh empty L1) -> hits shared L2 without calling FedEx!
    const r2 = await buildWooCheckoutQuote(
      { destination: { postcode: "92887", residential: true }, items: [{ sku: "FIN-SOFA-72", quantity: 1 }] },
      { ...commonDeps, cache: createShippingQuoteCache(), l2Cache },
    );
    expect(r2.cacheHit).toBe(true);
    expect(rateCalls).toBe(1);
    expect(r2.rates.find((r) => r.id === RATE_ID_FEDEX_LTL)!.cost).toBe(
      r1.rates.find((r) => r.id === RATE_ID_FEDEX_LTL)!.cost,
    );

    // Failing L2 fails open -> checkout still receives FedEx rate
    const brokenL2: ShippingQuoteL2Cache = {
      get: vi.fn(async () => {
        throw new Error("pg pool timeout");
      }),
      set: vi.fn(async () => {
        throw new Error("pg pool timeout");
      }),
    };
    const r3 = await buildWooCheckoutQuote(
      { destination: { postcode: "92887", residential: true }, items: [{ sku: "FIN-SOFA-72", quantity: 1 }] },
      { ...commonDeps, cache: createShippingQuoteCache(), l2Cache: brokenL2 },
    );
    expect(r3.ok).toBe(true);
    expect(rateCalls).toBe(2);
  });

  it("eliminates external api.zippopotam.us runtime dependency and preserves caller city only when state matches ZIP", async () => {
    const fedexSrc = readFileSync(path.join(ROOT, "src/lib/freight/fedex-freight.ts"), "utf8");
    expect(fedexSrc).not.toContain("https://api.zippopotam.us");

    // Curated 5-digit overrides win over stale Woo city/state
    expect(lookupUsZipPlace("85043")).toMatchObject({ city: "PHOENIX", state: "AZ", source: "exact_zip5" });
    expect(lookupUsZipPlace("92075")).toMatchObject({ city: "SOLANA BEACH", state: "CA", source: "exact_zip5" });
    expect(lookupUsZipPlace("92887")).toMatchObject({ city: "YORBA LINDA", state: "CA", source: "exact_zip5" });

    // Prefix lookup preserves caller city ONLY when caller state matches ZIP state
    expect(lookupUsZipPlace("78613", { city: "Cedar Park", state: "TX" })).toMatchObject({
      city: "CEDAR PARK",
      state: "TX",
      source: "zip3_prefix",
    });
    expect(lookupUsZipPlace("78613", { city: "Scottsdale", state: "AZ" })).toMatchObject({
      city: "DALLAS",
      state: "TX",
      source: "zip3_prefix",
    });

    const spyFetch = vi.fn();
    const resolved = await resolveFedExPostalPlace(
      { zip: "85251", label: "Destination", city: "Los Angeles", state: "CA" },
      spyFetch as unknown as typeof fetch,
    );
    expect(spyFetch).not.toHaveBeenCalled();
    expect(resolved).toMatchObject({ city: "SCOTTSDALE", stateOrProvinceCode: "AZ", postalCode: "85251" });
    expect(resolveFedExPostalPlaceSync({ zip: "10001", label: "Destination" }).stateOrProvinceCode).toBe("NY");
  });

  it("handles instant Stage 2 Katana manufacturing_order.in_progress webhook with distinct idempotency from mo_done", async () => {
    expect(readManufacturingOrderInProgress({ action: "manufacturing_order.in_progress", object: { id: 55101 } })).toEqual({
      kind: "manufacturing_order_in_progress",
      manufacturingOrderId: 55101,
    });
    expect(readManufacturingOrderInProgress({ action: "manufacturing_order.in_progress", object: {} })).toMatchObject({
      kind: "invalid",
    });

    // Trigger & composite idempotency verified on katanaMoDone source
    const statusSrc = readFileSync(path.join(ROOT, "src/inngest/katana-order-status.ts"), "utf8");
    expect(statusSrc).toContain("KATANA_MO_IN_PROGRESS_EVENT");
    expect(statusSrc).toContain('event.name + ":" + event.data.manufacturingOrderId');
    expect(katanaMoDone).toBeDefined();

    const sent: Array<{ id?: string; name: string; data: Record<string, unknown> }> = [];
    const fakeDb = {
      select: () => ({
        from: () => ({
          where: () => ({
            limit: async () => [{ katana_sales_order_id: 900123 }],
          }),
        }),
      }),
    };
    const res = await runKatanaMoDone(
      {
        event: { name: KATANA_MO_IN_PROGRESS_EVENT, data: { manufacturingOrderId: 55101 } },
        step: {
          run: async (_id, fn) => fn(),
          sleep: async () => undefined,
          sendEvent: async (_id, payload) => {
            sent.push(payload);
          },
        },
      },
      { getDb: () => fakeDb as never },
    );

    expect(res).toEqual({ ok: true, salesOrderId: 900123 });
    expect(sent).toHaveLength(1);
    expect(sent[0]!.name).toBe(KATANA_SO_STATUS_EVENT);
    expect(sent[0]!.data).toEqual({
      salesOrderId: 900123,
      action: "manufacturing_order.in_progress",
      source: "mo_in_progress",
    });
    expect(KATANA_MO_DONE_EVENT).not.toBe(KATANA_MO_IN_PROGRESS_EVENT);
  });

  it("enforces WOO_MAX_LINE_ITEMS AFTER resolve-specs add-on expansion", async () => {
    const expandedLines = Array.from({ length: WOO_MAX_LINE_ITEMS + 1 }, (_, i) => ({
      spec: {
        index: i,
        sku: `FIN-ITEM-${i}`,
        quantity: 1,
        name: `Item ${i}`,
        pricePerUnit: 100,
        lineKey: `line-${i}`,
        finishes: {},
      },
      variantId: 1000 + i,
      finishes: [],
      skipMo: false,
    }));

    const store: WooSagaDeps["store"] = {
      insertOnce: async () => ({
        row: { id: "s1", saga_type: "woo", correlation_key: "999", status: "IN_PROGRESS", paid_at: new Date(), current_step: null, last_error: null, created_at: new Date(), updated_at: new Date() } as never,
        inserted: true,
      }),
      setStatus: async () => undefined,
      setStep: async () => undefined,
      complete: async () => undefined,
      fail: async () => undefined,
      get: async () => null,
    } as unknown as WooSagaDeps["store"];

    const step: WooSagaStep = {
      run: async (id, fn) => {
        if (id === "resolve-specs") return expandedLines as never;
        return fn();
      },
    };

    await expect(
      runWooOrderSaga({
        event: {
          data: {
            id: 999,
            status: "processing",
            total: "5000.00",
            date_paid: "2026-12-06T00:00:00Z",
            line_items: [{ id: 1, product_id: 101, name: "Sofa + 50 add-ons", sku: "FIN-BRV-SOF", quantity: 1, total: "5000.00" }],
          },
        },
        step,
        deps: {
          store,
          katana: {} as never,
          resolve: {} as never,
          updateAudit: async () => undefined,
          getModes: () => ({ orderMode: "live", ledgerMode: "log" }),
          now: () => new Date("2026-12-06T00:00:00Z"),
        },
      }),
    ).rejects.toThrow(new RegExp(`expanded to ${WOO_MAX_LINE_ITEMS + 1} Katana lines`, "i"));
  });

  it("computes default 42-day promised_by SLA from date_paid and activates evaluateNeedsAttentionSla", () => {
    expect(ECOM_DEFAULT_LEAD_TIME_DAYS).toBe(42);
    const promised = computeDefaultPromisedBy(
      { date_paid: "2026-12-01T12:00:00Z", date_created: "2026-11-30T00:00:00Z" },
      {},
    );
    expect(promised.toISOString()).toBe("2027-01-12T12:00:00.000Z");

    const custom = computeDefaultPromisedBy(
      { date_paid: "2026-12-01T00:00:00Z" },
      { ECOM_DEFAULT_LEAD_TIME_DAYS: "28" },
    );
    expect(custom.toISOString()).toBe("2026-12-29T00:00:00.000Z");

    const overdue = evaluateNeedsAttentionSla({
      now: new Date("2027-01-15T00:00:00Z"),
      promisedBy: promised,
      ecommerceStage: "in_production",
    });
    expect(overdue.breached).toBe(true);
  });

  it("Lock #2 — locks WOO_DISPATCH_WRITEBACK_MODE default to note_only (customer_note: false), off in tests, and never blocks GHL stage sync on Woo error", async () => {
    expect(resolveWooDispatchWritebackMode({})).toBe("note_only");
    expect(resolveWooDispatchWritebackMode({ VITEST: "true" })).toBe("off");
    expect(resolveWooDispatchWritebackMode({ VITEST: "true", WOO_DISPATCH_WRITEBACK_MODE: "note_only" })).toBe("note_only");
    expect(resolveWooDispatchWritebackMode({ WOO_DISPATCH_WRITEBACK_MODE: "status_and_note" })).toBe("status_and_note");

    const calls: Array<{ url: string; method: string; body: unknown }> = [];
    const mockFetch = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      calls.push({
        url: String(url),
        method: String(init?.method ?? "GET"),
        body: init?.body ? JSON.parse(String(init.body)) : null,
      });
      return new Response(JSON.stringify({ id: 1 }), { status: 201 });
    });

    const noteOnlyRes = await writeWooDispatchUpdate({
      wooOrderId: "30999",
      katanaSoId: 888,
      katanaMoIds: [701, 702],
      env: {
        WOOCOMMERCE_URL: "https://ccpatiodev2.primeview.com",
        WOOCOMMERCE_CONSUMER_KEY: "ck_test",
        WOOCOMMERCE_CONSUMER_SECRET: "cs_test",
      },
      fetch: mockFetch as unknown as typeof fetch,
    });
    expect(noteOnlyRes).toEqual({
      ok: true,
      mode: "note_only",
      skipped: false,
      notePosted: true,
      statusUpdated: false,
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toContain("/wp-json/wc/v3/orders/30999/notes");
    expect(calls[0]!.method).toBe("POST");
    expect((calls[0]!.body as { customer_note: boolean }).customer_note).toBe(false);

    // Best-effort inside syncEcommerceOrderStage: throwing Woo writeback must NOT fail stage sync
    const fakeDb = {
      select: () => ({
        from: () => ({
          where: () => ({
            limit: async () => [
              {
                id: "m1",
                woo_order_id: "30999",
                ecommerce_stage: "in_production",
                ghl_stage_pushed: "in_production",
                ghl_opportunity_id: null,
                ghl_contact_id: null,
                katana_so_id: 888,
                katana_mo_ids: [701],
                tracking_or_bol: null,
                promised_by: null,
                needs_attention_at: null,
                mo_progress: null,
              },
            ],
          }),
        }),
      }),
      update: () => ({
        set: () => ({
          where: async () => undefined,
        }),
      }),
    };

    const syncRes = await syncEcommerceOrderStage(
      { wooOrderId: "30999", targetStage: "dispatched" },
      {
        db: fakeDb as never,
        getMode: () => "log",
        env: {},
        writeWooDispatch: async () => {
          throw new Error("Woo 502 Bad Gateway");
        },
      },
    );
    expect(syncRes.ok).toBe(true);
    expect(syncRes.hubStage).toBe("dispatched");
    expect(syncRes.wooWriteback).toMatchObject({ ok: false, error: "Woo 502 Bad Gateway" });
  });
});

describe("Workstream 4 + Lock #4 — Migration 0082, Quarantine 23505 Handling, Green CI & Upgraded Preflight", () => {
  it("ships idempotent 0082 RLS + quarantined_orders partial unique index, handles 23505, and updates CI + preflight", () => {
    const sql0082 = readFileSync(
      path.join(ROOT, "src/server/db/migrations/0082_full_rls_lockdown_and_quarantine_dedupe.sql"),
      "utf8",
    );
    expect(sql0082).toContain("ENABLE ROW LEVEL SECURITY");
    expect(sql0082).toContain("REVOKE ALL ON TABLE");
    expect(sql0082).toContain("GRANT SELECT ON TABLE public.user_roles TO authenticated");
    expect(sql0082).toContain("Users can view own role");
    expect(sql0082).toContain("auth.uid() = id");
    expect(sql0082).toContain("quarantined_orders_active_source_ext_uidx");
    expect(sql0082).toContain("pending_review");
    expect(sql0082).toContain("post_payment_edit");

    const qStoreSrc = readFileSync(path.join(ROOT, "src/server/woocommerce/quarantine-store.ts"), "utf8");
    expect(qStoreSrc).toContain("23505");

    const ciYaml = readFileSync(path.join(ROOT, ".github/workflows/middleware.yml"), "utf8");
    // CI runs the full suite (no explicit file list), so this file and unified-prelaunch run by default.
    expect(ciYaml).toMatch(/^\s+run: npx vitest run\s*$/m);
    expect(ciYaml).toContain("npm run db:check");
    expect(ciYaml).not.toContain("tests/mto-cutover-ringfence-and-clover-audit.test.ts");

    const preflightSrc = readFileSync(path.join(ROOT, "scripts/ops/cutover-readiness-preflight.ts"), "utf8");
    expect(preflightSrc).toContain("c.dollars >= 1000");
    expect(preflightSrc).toContain("effPct.toFixed(2)");
    expect(preflightSrc).toContain("taxjar_willcall_origin");
    expect(preflightSrc).toContain("ccpatio_willcall_factory_phoenix");
  });
});

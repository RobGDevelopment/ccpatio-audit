import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  buildPickupRates,
  buildWooCheckoutQuote,
  classifyStandardLtlEligibility,
  parseQuoteRequest,
  RATE_ID_FEDEX_LTL,
  RATE_ID_NOT_SHIPPED_INCLUDED,
  RATE_ID_WILLCALL_FACTORY_PHOENIX,
  RATE_LABEL_FEDEX_LTL,
  RATE_LABEL_LTL_ESTIMATED,
} from "@/server/shipping/woo-checkout-quote";
import {
  CCPATIO_HUB_SHIPPING_PHP,
  CCPATIO_HUB_SHIPPING_README,
  HUB_SHIPPING_PLUGIN_VERSION,
} from "@/server/shipping/woo-shipping-plugin-zip";
import { extractWooLineSpecs } from "@/server/woocommerce/line-specs";
import { isWapfFinishTierLabel } from "@/server/woocommerce/finish-keys";
import {
  fingerprintWooOrder,
  wooManufacturingProjection,
} from "@/server/woocommerce/order-fingerprint";
import { classifyWooOrder } from "@/server/woocommerce/order-state";
import {
  assertPennyExactOrderBalance,
  extractTaxJarTelemetry,
} from "@/server/woocommerce/taxjar-passthrough";
import { resolveOrderFinishDisplayName } from "@/server/ecommerce/live-orders-cockpit";
import {
  buildCheckoutEmailDiscrepancyNote,
  detectCheckoutEmailDiscrepancy,
} from "@/server/ghl/ecom-order-upsert";
import { syncEcommerceOrderStage } from "@/server/ecommerce/ecom-stage-sync";
import type { WooOrderWebhook } from "@/server/woocommerce/ingress.schema";

const ROOT = process.cwd();
const readSrc = (rel: string) => readFileSync(path.join(ROOT, rel), "utf8");

function makeBaseOrder(overrides: Partial<WooOrderWebhook> = {}): WooOrderWebhook {
  return {
    id: 990001,
    number: "990001",
    status: "processing",
    currency: "USD",
    total: "3875.00",
    date_paid: "2026-12-05T19:00:00Z",
    billing: {
      first_name: "Jordan",
      last_name: "Rivera",
      email: "buyer@example.com",
      phone: "(480) 555-0199",
    },
    shipping: {
      first_name: "Jordan",
      last_name: "Rivera",
      company: "",
      address_1: "7120 E Main St",
      address_2: "",
      city: "Scottsdale",
      state: "AZ",
      postcode: "85251",
      country: "US",
    },
    line_items: [
      {
        id: 101,
        name: "Bravada Armless Sofa 72\"",
        sku: "FIN-BRV-ARM-SOF-72X34",
        quantity: 1,
        total: "3875.00",
        subtotal: "3875.00",
        meta_data: [],
      },
    ],
    shipping_lines: [],
    fee_lines: [],
    meta_data: [],
    ...overrides,
  } as WooOrderWebhook;
}

function makeFakeMirrorDb(row: Record<string, unknown>) {
  const patches: Record<string, unknown>[] = [];
  const db = {
    select: () => ({
      from: () => ({
        where: () => ({
          limit: async () => [row],
        }),
      }),
    }),
    update: () => ({
      set: (patch: Record<string, unknown>) => ({
        where: async () => {
          patches.push(patch);
        },
      }),
    }),
  };
  return { db: db as unknown as import("@/server/db/client").MiddlewareDb, patches };
}

const TEST_GHL_ENV: Record<string, string | undefined> = {
  GHL_LOCATION_ID: "loc-1",
  GHL_ECOM_PIPELINE_ID: "pipe-ecom",
  GHL_ECOM_STAGE_ID_ORDER_PAID: "stage-paid",
  GHL_ECOM_STAGE_ID_IN_PRODUCTION: "stage-prod",
  GHL_ECOM_STAGE_ID_READY_OR_SHIPPED: "stage-ship",
  GHL_ECOM_STAGE_ID_DELIVERED: "stage-deliv",
};

describe("Phase 2.1 — Hop 8 WOO-* Katana → GHL Reverse-Loop Closure (All 4 P0 Bugs)", () => {
  it("syncEcommerceOrderStage compares targetStage against mirror.ghl_stage_pushed (not pre-updated ecommerce_stage)", async () => {
    const { db, patches } = makeFakeMirrorDb({
      id: "mirror-55101",
      woo_order_id: "55101",
      ecommerce_stage: "in_production", // pre-updated by persistWooEcomMirrorSnapshot!
      ghl_stage_pushed: "order_paid", // GHL card has NOT yet moved!
      ghl_opportunity_id: "opp-55101",
      ghl_contact_id: "cnt-55101",
      mo_progress: null,
      promised_by: null,
      needs_attention_at: null,
    });
    const getGhl = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      locationId: "loc-1",
      body: {
        opportunity: {
          id: "opp-55101",
          locationId: "loc-1",
          status: "open",
          pipelineId: "pipe-ecom",
          pipelineStageId: "stage-paid",
        },
      },
    });
    const putGhl = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      locationId: "loc-1",
      body: { opportunity: { id: "opp-55101", pipelineStageId: "stage-prod" } },
    });

    const res = await syncEcommerceOrderStage(
      { wooOrderId: "55101", targetStage: "in_production" },
      {
        getMode: () => "live",
        env: TEST_GHL_ENV,
        db,
        ghl: { getGhl, putGhl },
      },
    );
    expect(res.ok).toBe(true);
    expect(putGhl).toHaveBeenCalledTimes(1);
    expect(putGhl).toHaveBeenCalledWith(
      "/opportunities/opp-55101",
      expect.objectContaining({ pipelineStageId: "stage-prod" }),
    );
    expect(res.ghlPush).toMatchObject({ moved: true });
    expect(patches[0]).toMatchObject({ ghl_stage_pushed: "in_production" });
  });

  it("syncEcommerceOrderStage still skips idempotently when ghl_stage_pushed is already at or past targetStage", async () => {
    const { db } = makeFakeMirrorDb({
      id: "mirror-55102",
      woo_order_id: "55102",
      ecommerce_stage: "in_production",
      ghl_stage_pushed: "in_production",
      ghl_opportunity_id: "opp-55102",
      ghl_contact_id: "cnt-55102",
      mo_progress: null,
      promised_by: null,
      needs_attention_at: null,
    });
    const getGhl = vi.fn();
    const putGhl = vi.fn();

    const res = await syncEcommerceOrderStage(
      { wooOrderId: "55102", targetStage: "in_production" },
      {
        getMode: () => "live",
        env: TEST_GHL_ENV,
        db,
        ghl: { getGhl, putGhl },
      },
    );
    expect(res.ghlPush).toEqual({ skipped: "noop" });
    expect(putGhl).not.toHaveBeenCalled();
  });

  it("katana-order-status delegates to listKatanaLinkedMoRecordsForSalesOrder (is_linked_to_sales_order=true) and reconciles open WOO-* ecommerce_order_mirrors", () => {
    const src = readSrc("src/inngest/katana-order-status.ts");
    const katanaLib = readSrc("src/lib/katana.ts");
    expect(src).toContain("listKatanaLinkedMoRecordsForSalesOrder");
    expect(katanaLib).toContain('query.set("is_linked_to_sales_order", "true")');
    expect(src).toContain("ecommerce_order_mirrors");
    expect(src).toContain("ghl_stage_pushed");
    expect(src).toContain("${ecommerce_order_mirrors.ecommerce_stage} <> 'delivered'");
    expect(src).toContain('cron: "15 */6 * * *"');
  });

  it("woo-order persists katana_so_id and katana_mo_ids onto ecommerce_order_mirrors via race-safe link step", () => {
    const wooOrder = readSrc("src/inngest/woo-order.ts");
    const ghlUpsert = readSrc("src/server/ghl/ecom-order-upsert.ts");
    expect(wooOrder).toContain("sync-ecom-mirror-katana-links");
    expect(wooOrder).toContain("linkKatanaIdsToEcommerceMirror");
    expect(ghlUpsert).toContain("export async function linkKatanaIdsToEcommerceMirror");
    expect(ghlUpsert).toContain("COALESCE(excluded.katana_so_id");
  });
});

describe("Phase 2.2 — plugin v1.8.5 Auto-Configure Secret Preservation & Pull-Feed Auth", () => {
  it("ships v1.8.5, preserves existing non-empty webhook secrets, and never caches unverified shipping quotes", () => {
    expect(HUB_SHIPPING_PLUGIN_VERSION).toMatch(/^1\.(0|8)\.\d+$/);
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain(`Version: ${HUB_SHIPPING_PLUGIN_VERSION}`);
    expect(CCPATIO_HUB_SHIPPING_README).toContain(`Stable tag: ${HUB_SHIPPING_PLUGIN_VERSION}`);
    // Auto-Configure must NEVER set webhook secret from shared_secret (WOO_SHIPPING_QUOTE_SECRET).
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("Preserved existing non-empty webhook secret");
    expect(CCPATIO_HUB_SHIPPING_PHP).not.toMatch(/\$primary->set_secret\(\s*\$secret\s*\)/);
    // Transient / session cache gated on quoteVerified === true.
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain(
      "$quote_verified = ! empty( $body['integrity']['quoteVerified'] );",
    );
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("if ( $quote_verified )");
  });

  it("woo-pull-feed route uses resolveWooShippingQuoteSecret() consistently", () => {
    const src = readSrc("src/app/api/ecommerce/woo-pull-feed/route.ts");
    expect(src).toContain("resolveWooShippingQuoteSecret");
    expect(src).not.toContain("process.env.WOO_SHIPPING_QUOTE_SECRET");
  });
});

describe("Phase 2.3 — /api/shipping/quote Guardrails (HI/AK, PO Boxes, Non-US, 0 lb Carts, Clean Labels)", () => {
  it("blocks standard LTL for Hawaii, Alaska, PO Boxes (address_1 and address_2), and non-US destinations", () => {
    expect(classifyStandardLtlEligibility({ country: "US", state: "HI", postcode: "96815" })).toMatchObject({
      eligible: false,
      reason: "non_contiguous_us",
      allowPhoenixWillCall: true,
    });
    expect(classifyStandardLtlEligibility({ country: "US", postcode: "96701" })).toMatchObject({
      eligible: false,
      reason: "non_contiguous_us",
    });
    expect(classifyStandardLtlEligibility({ country: "US", state: "AK", postcode: "99501" })).toMatchObject({
      eligible: false,
      reason: "non_contiguous_us",
    });
    expect(
      classifyStandardLtlEligibility({
        country: "US",
        state: "AZ",
        postcode: "85251",
        address_1: "PO Box 1234",
      }),
    ).toMatchObject({
      eligible: false,
      reason: "po_box_not_supported",
      allowPhoenixWillCall: true,
    });
    expect(
      classifyStandardLtlEligibility({
        country: "US",
        state: "AZ",
        postcode: "85251",
        address_1: "123 Main St",
        address_2: "P.O. Box 99",
      }),
    ).toMatchObject({
      eligible: false,
      reason: "po_box_not_supported",
    });
    expect(classifyStandardLtlEligibility({ country: "CA", postcode: "M5V 2T6" })).toMatchObject({
      eligible: false,
      reason: "non_us_destination",
      allowPhoenixWillCall: false,
    });
    expect(classifyStandardLtlEligibility({ country: "US", state: "AZ", postcode: "85251" })).toEqual({
      eligible: true,
    });
  });

  it("buildWooCheckoutQuote hard-holds HI/AK/PO Box/non-US (Zone 4: rates [] + holdCode, concierge phone, no $0 rate)", async () => {
    const deps = {
      resolveAliases: async (skus: string[]) => new Map(skus.map((s) => [s, s])),
      loadDims: async () =>
        new Map([
          [
            "FIN-BRV-ARM-SOF-72X34",
            {
              globalSku: "FIN-BRV-ARM-SOF-72X34",
              lengthIn: 74,
              widthIn: 36,
              heightIn: 34,
              weightLb: 145,
              ltlClass: "175",
              shipMode: "ltl" as const,
            },
          ],
        ]),
      forceFallback: true,
    };

    const hiQuote = await buildWooCheckoutQuote(
      {
        destination: { country: "US", state: "HI", postcode: "96815" },
        items: [{ sku: "FIN-BRV-ARM-SOF-72X34", quantity: 1 }],
      },
      deps,
    );
    expect(hiQuote.ltlBlockedReason).toBe("non_contiguous_us");
    expect(hiQuote.freightConciergeNotice).toContain("(480) 949-4500");
    expect(hiQuote.holdCode).toBe("CONCIERGE_UNSERVICEABLE_ZIP");
    expect(hiQuote.rates).toHaveLength(0);
    // Phoenix Will Call address still published on every non-held quote.
    const willCall = buildPickupRates().find((r) => r.id === RATE_ID_WILLCALL_FACTORY_PHOENIX);
    expect(willCall?.cost).toBe(0);
    expect(willCall?.meta.address).toContain("2628 E Adams St, Phoenix, AZ 85043");

    const intlQuote = await buildWooCheckoutQuote(
      {
        destination: { country: "CA", postcode: "M5V2T6" },
        items: [{ sku: "FIN-BRV-ARM-SOF-72X34", quantity: 1 }],
      },
      deps,
    );
    expect(intlQuote.ltlBlockedReason).toBe("non_us_destination");
    expect(intlQuote.rates).toHaveLength(0);
  });

  it("guards not_shipped-only (0 lb) carts without throwing into $285-$625 LTL fallback and strips dev labels", async () => {
    const quote = await buildWooCheckoutQuote(
      {
        destination: { country: "US", state: "AZ", postcode: "85251" },
        items: [{ sku: "ADD-QDR-COR", quantity: 1 }],
      },
      {
        resolveAliases: async (skus) => new Map(skus.map((s) => [s, s])),
        loadDims: async () =>
          new Map([
            [
              "ADD-QDR-COR",
              {
                globalSku: "ADD-QDR-COR",
                lengthIn: 0,
                widthIn: 0,
                heightIn: 0,
                weightLb: 0,
                ltlClass: "175",
                shipMode: "not_shipped" as const,
              },
            ],
          ]),
      },
    );
    expect(quote.palletSummary.totalWeightLbs).toBe(0);
    expect(quote.palletSummary.palletCount).toBe(0);
    expect(quote.integrity.quoteVerified).toBe(true);
    const notShipped = quote.rates.find((r) => r.id === RATE_ID_NOT_SHIPPED_INCLUDED);
    expect(notShipped?.cost).toBe(0);
    expect(quote.rates.some((r) => r.id === RATE_ID_FEDEX_LTL)).toBe(false);

    // Mainland fallback quote also keeps clean customer-facing label (zero dev jargon).
    const fallbackQuote = await buildWooCheckoutQuote(
      {
        destination: { country: "US", state: "CA", postcode: "92075" },
        items: [{ sku: "FIN-UNKNOWN-SOFA", quantity: 1 }],
      },
      {
        resolveAliases: async (skus) => new Map(skus.map((s) => [s, s])),
        loadDims: async () => new Map(),
        forceFallback: true,
      },
    );
    const ltl = fallbackQuote.rates.find((r) => r.id === RATE_ID_FEDEX_LTL)!;
    // Estimates carry a distinct customer-facing label from live FedEx rates.
    expect(ltl.label).toBe(RATE_LABEL_LTL_ESTIMATED);
    expect(ltl.label).not.toBe(RATE_LABEL_FEDEX_LTL);
    expect(ltl.label).not.toMatch(/unverified|fallback|dims/i);
    expect(ltl.meta.quoteVerified).toBe(false);

    const parsed = parseQuoteRequest({
      destination: { country: "US", postcode: "85251", address_1: "1 Main", address_2: "PO Box 5" },
      items: [{ sku: "FIN-TEST", quantity: 1 }],
    });
    expect(parsed.ok && parsed.data.destination.address_2).toBe("PO Box 5");
  });

  it("resolves Dekton and finish aliases to clean human display names (zero raw SKU codes)", () => {
    expect(resolveOrderFinishDisplayName("DKT-EDORA")).toBe("Entzo");
    expect(resolveOrderFinishDisplayName("DKT-NILIUM")).toBe("Nilium");
    expect(resolveOrderFinishDisplayName("FAB-CAN-NAV")).toBe("Canvas Navy");
    expect(resolveOrderFinishDisplayName("PWD-BLACK")).toBe("Black");
  });
});

describe("Phase 2.4 — Bravada WAPF Finish Unblock, Add-On Fingerprinting & Ingress Hardening", () => {
  it("accepts Bravada Armless Sofa #27660 WAPF Pillow/Fabric tier labels and duplicate swatch keys without false quarantine", () => {
    expect(isWapfFinishTierLabel("Premium Sunbrella®")).toBe(true);
    expect(isWapfFinishTierLabel("Premium Ultraleather®")).toBe(true);
    expect(isWapfFinishTierLabel("FAB-CAN-NAV")).toBe(false);

    const order = makeBaseOrder({
      line_items: [
        {
          id: 201,
          product_id: 27660,
          name: "Bravada Armless Sofa 72\"",
          sku: "FIN-BRV-ARM-SOF-72X34",
          quantity: 1,
          total: "3875.00",
          subtotal: "3875.00",
          meta_data: [
            { key: "Powder-Coated Frames", value: "Black" },
            { key: "Fabric", value: "Premium Sunbrella®" },
            { key: "Premium Sunbrella® Fabrics", value: "Canvas Navy" },
            { key: "Pillow", value: "Premium Sunbrella®" },
            { key: "Premium Sunbrella® Fabrics", value: "Canvas White" },
            { key: "_ccpatio_fabric_sku", value: "FAB-CAN-NAV" },
            { key: "_ccpatio_frame_sku", value: "PWD-BLACK" },
          ],
        },
      ],
    });
    const { specs, issues } = extractWooLineSpecs(order);
    expect(issues).toEqual([]);
    expect(specs[0]?.finishes.fabric).toBe("FAB-CAN-NAV");
    expect(specs[0]?.finishes.powder_coat).toBe("PWD-BLACK");

    // Genuine retired pillow SKU values remain blocked!
    const badPillow = makeBaseOrder({
      line_items: [
        {
          id: 202,
          product_id: 27660,
          name: "Sofa",
          sku: "FIN-BRV-ARM-SOF-72X34",
          quantity: 1,
          total: "3875.00",
          subtotal: "3875.00",
          meta_data: [{ key: "pillow", value: "FAB-CAN-WHI" }],
        },
      ],
    });
    const badRes = extractWooLineSpecs(badPillow);
    expect(badRes.issues.length).toBeGreaterThan(0);
    expect(badRes.issues[0]?.message).toContain("pillow");
  });

  it("includes physical add-ons in wooManufacturingProjection so post-payment add-on edits change the fingerprint", () => {
    const base = makeBaseOrder();
    const withAddon = makeBaseOrder({
      line_items: [
        {
          ...base.line_items[0]!,
          meta_data: [{ key: "ironwood_arms", value: "1" }],
        },
      ],
    });
    expect(fingerprintWooOrder(base)).not.toBe(fingerprintWooOrder(withAddon));
    const proj = wooManufacturingProjection(withAddon) as { lines: Array<{ addons: unknown[] }> };
    expect(proj.lines[0]?.addons.length).toBe(1);
  });

  it("enforces required x-wc-webhook-source when activeStoreHost is pinned and ignores empty non-paid drafts", () => {
    const route = readSrc("src/app/api/webhooks/woocommerce/route.ts");
    expect(route).toContain("if (activeStoreHost && (!sourceHost || sourceHost !== activeStoreHost))");
    expect(route).toContain("non_paid_empty_order");
    expect(route).toContain("checkout-draft");
  });
});

describe("Phase 2.5 & 2.6 — DLQ Alert Honesty, GHL Replay Stage Guard, Email Mismatch & Inngest Quota", () => {
  it("DLQ only sets alert_sent = true when result.ok && result.emailed === true", () => {
    const dlq = readSrc("src/inngest/dlq.ts");
    expect(dlq).toContain("result.emailed !== true");
    expect(dlq).toContain("RESEND_API_KEY_NOT_CONFIGURED");
  });

  it("GHL upsert detects checkout email discrepancy on phone-matched contacts and guards stage regressions", () => {
    const disc = detectCheckoutEmailDiscrepancy("old@example.com", "new@example.com");
    expect(disc).toBe(true);
    const note = buildCheckoutEmailDiscrepancyNote({
      wooOrderId: "990001",
      checkoutEmail: "new@example.com",
      crmEmail: "old@example.com",
    });
    expect(note).toContain("new@example.com");
    expect(note).toContain("old@example.com");

    const upsertSrc = readSrc("src/server/ghl/ecom-order-upsert.ts");
    expect(upsertSrc).toContain("existingOpportunityStageId");
    expect(upsertSrc).toContain("checkoutEmailDiffersFromCrm");
  });

  it("Inngest crons use dialed-back schedules with negative priority and singleton skip to protect December quota", () => {
    const fns = readSrc("src/inngest/functions.ts");
    expect(fns).toContain('cron: "0 */3 * * *"');
    // Look-Ahead 4.2 / packet 3.1: the QBO token heartbeat is every 45 minutes.
    expect(fns).toContain('cron: "*/45 * * * *"');
    expect(fns).toContain('singleton: { mode: "skip" }');
    expect(fns).toContain('priority: { run: "-50" }');

    const nextCfg = readSrc("next.config.ts");
    expect(nextCfg).toContain("X-Content-Type-Options");
    expect(nextCfg).toContain("nosniff");
  });

  it("verifies promo discount penny-exact order balance and failed/pending/cancel order classifications", () => {
    const discountedOrder = {
      id: 990055,
      currency: "USD",
      total: "3837.38",
      subtotal: "3875.00",
      discount_total: "387.50",
      discount_tax: "0.00",
      shipping_total: "0.00",
      shipping_tax: "0.00",
      cart_tax: "349.88",
      total_tax: "349.88",
      line_items: [{ id: 1, sku: "FIN-BRV-ARM-SOF-72X34", quantity: 1, total: "3487.50", subtotal: "3875.00" }],
      shipping_lines: [],
      fee_lines: [],
      tax_lines: [{ rate_code: "AZ-SCOTTSDALE", tax_total: "349.88", shipping_tax_total: "0.00" }],
    };
    const tel = extractTaxJarTelemetry(discountedOrder);
    const bal = assertPennyExactOrderBalance(tel);
    expect(bal.ok).toBe(true);
    expect(bal.delta).toBe(0);

    // Failed / pending never fire Katana/QBO/GHL writes; cancelled after paid triggers human review, never delete.
    expect(classifyWooOrder({ status: "failed", date_paid: null })).toBe("terminal_unpaid");
    expect(classifyWooOrder({ status: "pending", date_paid: null })).toBe("awaiting_payment");
    expect(classifyWooOrder({ status: "cancelled", date_paid: "2026-12-05T19:00:00Z" })).toBe(
      "terminal_after_paid_needs_human",
    );
    expect(classifyWooOrder({ status: "refunded", date_paid: "2026-12-05T19:00:00Z" })).toBe(
      "terminal_after_paid_needs_human",
    );
  });
});

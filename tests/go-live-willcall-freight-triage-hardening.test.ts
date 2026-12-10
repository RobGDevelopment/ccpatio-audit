/**
 * Go-live hardening: Will Call detection vs LTL, freight fallback integrity,
 * provisional-MO / ledger_triage visibility.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  detectFulfillmentModeFromWoo,
  FULFILLMENT_MODE_TAGS,
  planContactTagsToAppend,
} from "@/server/ghl/ecom-order-upsert";
import {
  ECOM_FULFILLMENT_MODES,
  isEcomFulfillmentMode,
} from "@/server/ecommerce/ecom-order-stage";
import {
  RATE_ID_FEDEX_LTL,
  RATE_ID_WILLCALL_FACTORY_PHOENIX,
  RATE_LABEL_FEDEX_LTL_UNVERIFIED_SUFFIX,
  buildWooCheckoutQuote,
  classifyFreightQuoteIntegrity,
  resolveCartItems,
  type CatalogDimRow,
} from "@/server/shipping/woo-checkout-quote";
import { planMarkPickedUp } from "@/server/ecommerce/ecom-fulfillment-actions";
import {
  buildCockpitFulfillmentBadge,
  cockpitFulfillmentActions,
} from "@/server/ecommerce/live-orders-cockpit";
import { fulfillmentModeLabel } from "@/server/ecommerce/live-orders-lookup";
import {
  classifyOrderOpsVisibility,
  detectProvisionalMoRisk,
  LEDGER_TRIAGED_STEP,
} from "@/server/ecommerce/ops-triage-visibility";
import {
  PROVISIONAL_RECIPE,
  buildProvisionalMoOpsWarning,
} from "@/server/ecommerce/provisional-shell";
import { buildOrderLedgerPipelineView } from "@/app/embed/orders/OrderLedgerStatusStrip";
import {
  assertPennyExactOrderBalance,
  formatPennyBalanceOpsWarning,
} from "@/server/woocommerce/taxjar-passthrough";

const root = process.cwd();
function read(rel: string): string {
  return readFileSync(join(root, rel), "utf8");
}

describe("Phoenix Factory Will Call detection (vs FEDEX_LTL)", () => {
  it("includes FACTORY_WILL_CALL_PHOENIX in ECOM_FULFILLMENT_MODES", () => {
    expect(ECOM_FULFILLMENT_MODES).toContain("FACTORY_WILL_CALL_PHOENIX");
    expect(isEcomFulfillmentMode("FACTORY_WILL_CALL_PHOENIX")).toBe(true);
  });

  it("maps ccpatio_willcall_factory_phoenix to FACTORY_WILL_CALL_PHOENIX (not FEDEX_LTL)", () => {
    expect(
      detectFulfillmentModeFromWoo({
        shipping_lines: [{ method_id: RATE_ID_WILLCALL_FACTORY_PHOENIX }],
      }),
    ).toBe("FACTORY_WILL_CALL_PHOENIX");
    expect(
      detectFulfillmentModeFromWoo({
        shipping_lines: [
          {
            method_id: `flat_rate:${RATE_ID_WILLCALL_FACTORY_PHOENIX}`,
            method_title: "Will Call — Factory Phoenix, Arizona (85043)",
          },
        ],
      }),
    ).toBe("FACTORY_WILL_CALL_PHOENIX");
    expect(
      detectFulfillmentModeFromWoo({
        shipping_lines: [{ method_title: "Will Call Factory Phoenix" }],
      }),
    ).toBe("FACTORY_WILL_CALL_PHOENIX");
  });

  it("still maps FedEx LTL rate id to FEDEX_LTL", () => {
    expect(
      detectFulfillmentModeFromWoo({
        shipping_lines: [{ method_id: RATE_ID_FEDEX_LTL }],
      }),
    ).toBe("FEDEX_LTL");
  });

  it("does not confuse will-call with factory delivery team", () => {
    expect(
      detectFulfillmentModeFromWoo({
        shipping_lines: [
          {
            method_id: RATE_ID_WILLCALL_FACTORY_PHOENIX,
            method_title: "Will Call — Factory Phoenix",
          },
        ],
      }),
    ).not.toBe("FACTORY_DELIVERY_TEAM");
    expect(
      detectFulfillmentModeFromWoo({
        shipping_lines: [{ method_title: "Factory Delivery Team" }],
      }),
    ).toBe("FACTORY_DELIVERY_TEAM");
  });

  it("tags + labels + cockpit pickup for Will Call Phoenix", () => {
    expect(FULFILLMENT_MODE_TAGS.FACTORY_WILL_CALL_PHOENIX).toBe(
      "Factory Will Call Phoenix",
    );
    expect(fulfillmentModeLabel("FACTORY_WILL_CALL_PHOENIX")).toMatch(/Will Call/i);
    expect(
      planContactTagsToAppend({
        existingTags: [],
        fulfillmentMode: "FACTORY_WILL_CALL_PHOENIX",
        isRepeatBuyer: false,
      }),
    ).toContain("Factory Will Call Phoenix");

    const badge = buildCockpitFulfillmentBadge("FACTORY_WILL_CALL_PHOENIX");
    expect(badge.kind).toBe("factory_will_call_phoenix");
    expect(badge.dispatchHint).toMatch(/Phoenix factory/i);

    const actions = cockpitFulfillmentActions({
      fulfillmentMode: "FACTORY_WILL_CALL_PHOENIX",
      ecommerceStage: "qc_ready",
    });
    expect(actions.canMarkPickedUp).toBe(true);
    expect(actions.canFlipCarrierMode).toBe(false);
    expect(actions.canRecognizeDispatch).toBe(false);

    const plan = planMarkPickedUp({
      fulfillmentMode: "FACTORY_WILL_CALL_PHOENIX",
      ecommerceStage: "qc_ready",
      actor: { confirmed: true, ghlUserId: "u1", ghlUserEmail: "ops@ccpatio.com" },
    });
    expect(plan).toMatchObject({
      action: "recognize_and_deliver",
      mode: "FACTORY_WILL_CALL_PHOENIX",
      targetStage: "delivered",
    });
  });
});

describe("Freight quote integrity · missing / fallback dims", () => {
  it("marks forceFallback + missing dims as unverified", () => {
    const integrity = classifyFreightQuoteIntegrity({
      usedFallbackDims: true,
      rateSource: "fallback_zone_matrix",
      forceFallback: true,
      fallbackReason: "Forced · forceFallback=true",
    });
    expect(integrity.dimsVerified).toBe(false);
    expect(integrity.ltlRateVerified).toBe(false);
    expect(integrity.quoteVerified).toBe(false);
    expect(integrity.reasons).toEqual(
      expect.arrayContaining([
        "missing_or_fallback_dims",
        "force_fallback",
        "fallback_zone_matrix",
      ]),
    );
  });

  it("marks live FedEx with complete dims as verified", () => {
    const integrity = classifyFreightQuoteIntegrity({
      usedFallbackDims: false,
      rateSource: "fedex_ltl_live",
    });
    expect(integrity.quoteVerified).toBe(true);
    expect(integrity.reasons).toEqual([]);
  });

  it("marks emergency $395-style source as unverified", () => {
    const integrity = classifyFreightQuoteIntegrity({
      usedFallbackDims: false,
      rateSource: "emergency_fallback",
    });
    expect(integrity.quoteVerified).toBe(false);
    expect(integrity.reasons).toContain("emergency_fallback");
  });

  it("resolveCartItems sets usedFallbackDims when catalog dims missing", () => {
    const dimMap = new Map<string, CatalogDimRow>();
    const resolved = resolveCartItems(
      [{ sku: "FIN-UNKNOWN-SOFA", quantity: 1 }],
      new Map(),
      dimMap,
    );
    expect(resolved[0]!.usedFallbackDims).toBe(true);
  });

  it("buildWooCheckoutQuote labels LTL as ESTIMATE when fallback dims / forceFallback", async () => {
    const quote = await buildWooCheckoutQuote(
      {
        // Zone 3 destination (85043 is Zone 1 White Glove, which has no LTL rate).
        destination: { country: "US", state: "TX", postcode: "78701", city: "Austin" },
        items: [{ sku: "FIN-MISSING-DIMS-SOFA", quantity: 1 }],
      },
      {
        resolveAliases: async (skus) => {
          const m = new Map<string, string>();
          for (const s of skus) m.set(s, s);
          return m;
        },
        loadDims: async () => new Map(),
        forceFallback: true,
        now: () => 1_700_000_000_000,
      },
    );
    expect(quote.integrity.quoteVerified).toBe(false);
    expect(quote.palletSummary.usedFallbackDims).toBe(true);
    const ltl = quote.rates.find((r) => r.id === RATE_ID_FEDEX_LTL)!;
    // Customer-facing label never leaks internal diagnostic suffixes; flags live in meta & integrity.
    expect(ltl.label).not.toContain(RATE_LABEL_FEDEX_LTL_UNVERIFIED_SUFFIX);
    expect(ltl.label).not.toMatch(/unverified|fallback/i);
    expect(ltl.meta.unverified).toBe(true);
    expect(ltl.meta.quoteVerified).toBe(false);
    expect(ltl.rateSource).toBe("fallback_zone_matrix");
  });
});

describe("Provisional-MO & ledger triage visibility", () => {
  it("buildProvisionalMoOpsWarning fires for provisional shells with generics", () => {
    const warn = buildProvisionalMoOpsWarning({
      provisionalShell: true,
      sku: "FIN-TEST-SOFA",
      fabricSku: PROVISIONAL_RECIPE[0],
      powderSku: PROVISIONAL_RECIPE[1],
    });
    expect(warn?.code).toBe("provisional_shell_mo");
    expect(warn?.message).toMatch(/PROVISIONAL SHELL MO/i);
    expect(warn?.message).toContain("RM-FAB-GENERIC");
  });

  it("detectProvisionalMoRisk from generic finish SKUs", () => {
    const risk = detectProvisionalMoRisk({
      finishSkus: ["RM-FAB-GENERIC", "PWD-BLK"],
    });
    expect(risk?.code).toBe("provisional_shell_mo");
  });

  it("COMPLETED + ledger_triaged_for_qbo is NOT verifiedComplete", () => {
    const ops = classifyOrderOpsVisibility({
      sagaStatus: "COMPLETED",
      currentStep: LEDGER_TRIAGED_STEP,
    });
    expect(ops.verifiedComplete).toBe(false);
    expect(ops.flags.some((f) => f.code === "ledger_triaged_for_qbo")).toBe(true);

    const view = buildOrderLedgerPipelineView({
      wooOrderId: "4242",
      sagaStatus: "COMPLETED",
      currentStep: LEDGER_TRIAGED_STEP,
      canPostToQbo: true,
      wooLedgerMode: "live",
      qboLedgerMode: "live",
      katanaSoId: 99,
      katanaMoIds: [1001],
    });
    expect(view.verifiedComplete).toBe(false);
    expect(view.opsFlags.some((f) => f.code === "ledger_triaged_for_qbo")).toBe(true);
    expect(view.lanes.find((l) => l.key === "hub")?.tone).toBe("warn");
    expect(view.lanes.find((l) => l.key === "qbo")?.tone).toBe("warn");
    expect(view.summary).toMatch(/ledger_triage/i);
    expect(view.summary).not.toMatch(/^Path B saga completed/);
  });

  it("provisional shell lines surface warn on Katana lane and block verifiedComplete", () => {
    const view = buildOrderLedgerPipelineView({
      wooOrderId: "4243",
      sagaStatus: "COMPLETED",
      currentStep: "ledger_posted_to_qbo",
      canPostToQbo: true,
      wooLedgerMode: "live",
      qboLedgerMode: "live",
      katanaSoId: 50,
      katanaMoIds: [51],
      provisionalShellLines: 1,
    });
    expect(view.verifiedComplete).toBe(false);
    expect(view.opsFlags.some((f) => f.code === "provisional_shell_mo")).toBe(true);
    expect(view.lanes.find((l) => l.key === "katana")?.state).toMatch(/PROVISIONAL SHELL/);
    expect(view.lanes.find((l) => l.key === "katana")?.tone).toBe("warn");
  });

  it("penny-balance mismatch formats an ops warning and blocks verifiedComplete", () => {
    const balance = assertPennyExactOrderBalance({
      order_total: 100,
      line_items_subtotal: 80,
      discount_total: 0,
      shipping_total: 10,
      total_tax: 5,
      cart_tax: 5,
      shipping_tax: 0,
      fee_lines_total: 0,
      tax_lines: [],
      shipping_lines: [],
      exemption: {
        taxjar_exemption_type: null,
        is_vat_exempt: false,
        tax_exemption_type: null,
      },
    });
    // 80+10+5=95 ≠ 100
    expect(balance.ok).toBe(false);
    const formatted = formatPennyBalanceOpsWarning(balance);
    expect(formatted?.code).toBe("penny_balance_mismatch");

    const ops = classifyOrderOpsVisibility({
      sagaStatus: "COMPLETED",
      pennyBalanceOk: false,
      pennyBalanceMessage: formatted?.message,
    });
    expect(ops.verifiedComplete).toBe(false);
    expect(ops.flags.some((f) => f.code === "penny_balance_mismatch")).toBe(true);
    expect(ops.flags.find((f) => f.code === "penny_balance_mismatch")?.message).toMatch(/Δ/);
  });

  it("quarantined paid order is never verifiedComplete", () => {
    const view = buildOrderLedgerPipelineView({
      wooOrderId: "4244",
      sagaStatus: null,
      quarantineId: 7,
      quarantineStatus: "pending_review",
      canPostToQbo: false,
      wooLedgerMode: "log",
      qboLedgerMode: "log",
    });
    expect(view.verifiedComplete).toBe(false);
    expect(view.opsFlags.some((f) => f.code === "quarantined_paid_order")).toBe(true);
  });
});

describe("source wiring (no silent shortcuts)", () => {
  it("detector imports RATE_ID_WILLCALL_FACTORY_PHOENIX", () => {
    const src = read("src/server/ghl/ecom-order-upsert.ts");
    expect(src).toContain("RATE_ID_WILLCALL_FACTORY_PHOENIX");
    expect(src).toContain("FACTORY_WILL_CALL_PHOENIX");
  });

  it("quote route documents integrity.quoteVerified=false on forceFallback catch", () => {
    const route = read("src/app/api/shipping/quote/route.ts");
    expect(route).toContain("integrity.quoteVerified=false");
    expect(route).toContain("forceFallback: true");
  });
});

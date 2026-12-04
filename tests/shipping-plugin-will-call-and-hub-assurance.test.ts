/**
 * Strike: shipping-plugin-will-call-and-hub-assurance
 * Phoenix Factory Will Call only · plugin v1.7.0 / buyer-options-ssot · emergency_fallback without showrooms.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  RATE_ID_FEDEX_LTL,
  RATE_ID_PICKUP_SCOTTSDALE,
  RATE_ID_PICKUP_SOLANA,
  RATE_ID_WILLCALL_FACTORY_PHOENIX,
  RATE_LABEL_WILLCALL_FACTORY_PHOENIX,
  buildPickupRates,
  buildWooCheckoutQuote,
  type CatalogDimRow,
} from "@/server/shipping/woo-checkout-quote";
import {
  CCPATIO_HUB_SHIPPING_PHP,
  CCPATIO_HUB_SHIPPING_README,
  HUB_SHIPPING_PLUGIN_BUILD,
  HUB_SHIPPING_PLUGIN_VERSION,
  hubShippingPhpHasWillCallPhoenixOnlyEmergency,
  hubShippingPhpHasV153NeverParentVariationsArmor,
} from "@/server/shipping/woo-shipping-plugin-zip";
import {
  SHIPPING_METHOD_CATALOG,
  listActiveShippingMethods,
  pluginZipDeployRequiredForPolicyChange,
  DEFAULT_SHIPPING_PICKUP_POLICY,
} from "@/server/ecommerce/shipping-pickup-policy";

function dim(
  sku: string,
  lengthIn: number,
  widthIn: number,
  heightIn: number,
  weightLb: number,
): CatalogDimRow {
  return {
    globalSku: sku,
    lengthIn,
    widthIn,
    heightIn,
    weightLb,
    shipMode: "ltl",
    ltlClass: "175",
  };
}

describe("shipping-plugin-will-call-and-hub-assurance", () => {
  it("ships identifiable plugin v1.7.0 / buyer-options-ssot metadata", () => {
    expect(HUB_SHIPPING_PLUGIN_VERSION).toBe("1.7.0");
    expect(HUB_SHIPPING_PLUGIN_BUILD).toBe("buyer-options-ssot");
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain(`Version: ${HUB_SHIPPING_PLUGIN_VERSION}`);
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain(
      `define( 'CCPATIO_HUB_SHIPPING_VERSION', '${HUB_SHIPPING_PLUGIN_VERSION}' )`,
    );
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain(
      `define( 'CCPATIO_HUB_SHIPPING_BUILD', '${HUB_SHIPPING_PLUGIN_BUILD}' )`,
    );
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain(`CC Patio Build: ${HUB_SHIPPING_PLUGIN_BUILD}`);
    expect(CCPATIO_HUB_SHIPPING_README).toContain(`Stable tag: ${HUB_SHIPPING_PLUGIN_VERSION}`);
    expect(CCPATIO_HUB_SHIPPING_README).toContain(HUB_SHIPPING_PLUGIN_BUILD);
    expect(hubShippingPhpHasV153NeverParentVariationsArmor()).toBe(true);
  });

  it("emergency_fallback offers Estimated LTL $395 + Phoenix Will Call only (no showrooms)", () => {
    expect(hubShippingPhpHasWillCallPhoenixOnlyEmergency()).toBe(true);
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("add_emergency_checkout_rates");
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("'default' => '395.00'");
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain(
      "Estimated LTL Freight — Enter ZIP for Live Rate",
    );
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain(RATE_ID_WILLCALL_FACTORY_PHOENIX);
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain(RATE_LABEL_WILLCALL_FACTORY_PHOENIX);
    expect(CCPATIO_HUB_SHIPPING_PHP).not.toContain("Hub unreachable");
    expect(CCPATIO_HUB_SHIPPING_PHP).not.toContain("Freight (estimated - Hub unreachable)");

    const emergencyIdx = CCPATIO_HUB_SHIPPING_PHP.indexOf(
      "function add_emergency_checkout_rates",
    );
    const calculateIdx = CCPATIO_HUB_SHIPPING_PHP.indexOf(
      "function calculate_shipping",
      emergencyIdx,
    );
    const block = CCPATIO_HUB_SHIPPING_PHP.slice(emergencyIdx, calculateIdx);
    expect(block).not.toContain("ccpatio_pickup_scottsdale");
    expect(block).not.toContain("ccpatio_pickup_solana");
    expect(block).not.toContain("Showroom Pickup — Scottsdale");
    expect(block).not.toContain("Showroom Pickup — Solana Beach");
  });

  it("hardens quote auth with baked Hub URL / secret fallbacks", () => {
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("function resolve_hub_url");
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("function resolve_shared_secret");
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("CCPATIO_HUB_BAKED_HUB_URL");
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("CCPATIO_HUB_BAKED_SHARED_SECRET");
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("X-CCPatio-Shipping-Secret");
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("/api/shipping/quote");
    expect(CCPATIO_HUB_SHIPPING_README).toContain("WOO_SHIPPING_QUOTE_SECRET");
    expect(CCPATIO_HUB_SHIPPING_README).toContain("https://hub.ccpatio.com");
  });

  it("Hub buildPickupRates returns Phoenix Factory Will Call only", () => {
    const off = buildPickupRates();
    expect(off.map((r) => r.id)).toEqual([RATE_ID_WILLCALL_FACTORY_PHOENIX]);
    expect(off[0]!.cost).toBe(0);
    expect(off[0]!.taxable).toBe(false);
    expect(off[0]!.label).toBe(RATE_LABEL_WILLCALL_FACTORY_PHOENIX);

    // Deprecated flag ignored — showrooms stay retired.
    const on = buildPickupRates({ allowSolanaBeachPickup: true });
    expect(on.map((r) => r.id)).toEqual([RATE_ID_WILLCALL_FACTORY_PHOENIX]);
    expect(on.find((r) => r.id === RATE_ID_PICKUP_SCOTTSDALE)).toBeUndefined();
    expect(on.find((r) => r.id === RATE_ID_PICKUP_SOLANA)).toBeUndefined();
  });

  it("buildWooCheckoutQuote returns LTL + Will Call only (even if Solana toggle true)", async () => {
    const dimMap = new Map<string, CatalogDimRow>([
      ["FIN-SOFA-84", dim("FIN-SOFA-84", 84, 36, 32, 140)],
    ]);
    const quote = await buildWooCheckoutQuote(
      {
        destination: { postcode: "85254", state: "AZ", city: "Scottsdale", residential: true },
        items: [{ sku: "FIN-SOFA-84", quantity: 1 }],
      },
      {
        resolveAliases: async (skus) => {
          const m = new Map<string, string>();
          for (const s of skus) m.set(s, s);
          return m;
        },
        loadDims: async () => dimMap,
        forceFallback: true,
        originZip: "85043",
        allowSolanaBeachPickup: true,
      },
    );
    expect(quote.rates.map((r) => r.id)).toEqual([
      RATE_ID_FEDEX_LTL,
      RATE_ID_WILLCALL_FACTORY_PHOENIX,
    ]);
    expect(quote.rates.find((r) => r.id === RATE_ID_WILLCALL_FACTORY_PHOENIX)!.cost).toBe(0);
  });

  it("active shipping catalog is FedEx + Will Call only; showrooms retired", () => {
    const active = listActiveShippingMethods();
    expect(active.map((m) => m.id)).toEqual([
      RATE_ID_FEDEX_LTL,
      RATE_ID_WILLCALL_FACTORY_PHOENIX,
    ]);
    expect(
      SHIPPING_METHOD_CATALOG.find((m) => m.id === RATE_ID_PICKUP_SCOTTSDALE)?.surface,
    ).toBe("retired_historical");
    expect(
      SHIPPING_METHOD_CATALOG.find((m) => m.id === RATE_ID_PICKUP_SOLANA)?.surface,
    ).toBe("retired_historical");
    const zip = pluginZipDeployRequiredForPolicyChange(
      { ...DEFAULT_SHIPPING_PICKUP_POLICY, allowSolanaBeachPickup: false },
      { ...DEFAULT_SHIPPING_PICKUP_POLICY, allowSolanaBeachPickup: true },
    );
    expect(zip.required).toBe(false);
  });

  it("console + portal label plugin v1.7.0 and Will Call-only copy", () => {
    const consoleUi = readFileSync(
      join(process.cwd(), "src/components/shipping/ShippingTaxjarConsole.tsx"),
      "utf8",
    );
    expect(consoleUi).toContain("Download ccpatio-hub-shipping.zip (v1.7.0)");
    expect(consoleUi).toContain("buyer-options-ssot");
    expect(consoleUi).toContain("Phoenix Factory Will Call only (v1.7.0)");
    expect(consoleUi).toContain("method-showroom-pickups-retired");
    expect(consoleUi).not.toContain("Download ccpatio-hub-shipping.zip (v1.6.0)");

    const portal = readFileSync(
      join(
        process.cwd(),
        "src/app/embed/admin/master-catalog/ecommerce/EcommerceCertificationPortal.tsx",
      ),
      "utf8",
    );
    expect(portal).toContain("plugin v1.7.0");
    expect(portal).toContain("ccpatio-hub-shipping.zip v1.7.0");
  });
});

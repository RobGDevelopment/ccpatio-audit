/**
 * Strike: shipping-plugin-will-call-and-hub-assurance
 * Phoenix Factory Will Call only · plugin v1.8.5 / simple-swatches-apf-yield · emergency_fallback without showrooms.
 */
import { inflateRawSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { GET as shippingPluginGet } from "@/app/api/partner/primeview-handoff/shipping-plugin/route";
import {
  RATE_ID_FEDEX_LTL,
  RATE_ID_PICKUP_SCOTTSDALE,
  RATE_ID_PICKUP_SOLANA,
  RATE_ID_WHITE_GLOVE_PHX_METRO,
  RATE_ID_WILLCALL_FACTORY_PHOENIX,
  RATE_LABEL_WILLCALL_FACTORY_PHOENIX,
  authorizeShippingQuoteRequest,
  buildPickupRates,
  buildWooCheckoutQuote,
  resolveWooShippingQuoteSecret,
  type CatalogDimRow,
} from "@/server/shipping/woo-checkout-quote";
import {
  CCPATIO_HUB_SHIPPING_PHP,
  CCPATIO_HUB_SHIPPING_README,
  HUB_SHIPPING_PLUGIN_BUILD,
  HUB_SHIPPING_PLUGIN_VERSION,
  buildCcpatioHubShippingZip,
  hubShippingPhpHasWillCallPhoenixOnlyEmergency,
  hubShippingPhpHasV153NeverParentVariationsArmor,
  hubShippingZipContainsPhp,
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

function extractPhpFromZip(zip: Buffer): string {
  expect(zip[0]).toBe(0x50);
  expect(zip[1]).toBe(0x4b);
  const nameLen = zip.readUInt16LE(26);
  const extraLen = zip.readUInt16LE(28);
  const method = zip.readUInt16LE(8);
  const compSize = zip.readUInt32LE(18);
  const dataStart = 30 + nameLen + extraLen;
  expect(method).toBe(8);
  return inflateRawSync(zip.subarray(dataStart, dataStart + compSize)).toString(
    "utf8",
  );
}

describe("shipping-plugin-will-call-and-hub-assurance", () => {
  it("ships identifiable plugin v1.8.5 / zero-trust-simple-atc metadata", () => {
    expect(HUB_SHIPPING_PLUGIN_VERSION).toMatch(/^1\.(0|8)\.\d+$/);
    expect(HUB_SHIPPING_PLUGIN_BUILD).toMatch(/^zero-trust/);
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

  it("buildWooCheckoutQuote returns Zone 1 White Glove + Will Call only (even if Solana toggle true)", async () => {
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
      RATE_ID_WHITE_GLOVE_PHX_METRO,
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

  it("console + portal label plugin v1.8.5 and Will Call-only copy", () => {
    const consoleUi = readFileSync(
      join(process.cwd(), "src/components/shipping/ShippingTaxjarConsole.tsx"),
      "utf8",
    );
    expect(consoleUi).toContain(`Download ccpatio-hub-shipping.zip (v${HUB_SHIPPING_PLUGIN_VERSION}`);
    expect(consoleUi).toMatch(/zero-trust/);
    expect(consoleUi).toContain(`Phoenix Factory Will Call only (v${HUB_SHIPPING_PLUGIN_VERSION}`);
    expect(consoleUi).toContain("method-showroom-pickups-retired");
    expect(consoleUi).not.toContain("Download ccpatio-hub-shipping.zip (v1.6.0)");

    const portal = readFileSync(
      join(
        process.cwd(),
        "src/app/embed/admin/master-catalog/ecommerce/EcommerceCertificationPortal.tsx",
      ),
      "utf8",
    );
    expect(portal).toContain(`plugin v${HUB_SHIPPING_PLUGIN_VERSION}`);
    expect(portal).toContain(`ccpatio-hub-shipping.zip v${HUB_SHIPPING_PLUGIN_VERSION}`);
  });

  it("ccpatio-hub-shipping.zip downloads with explicit or derived secret; quote API matches baked header", async () => {
    const prevPartner = process.env.PRIMEVIEW_HANDOFF_TOKEN;
    const prevQuote = process.env.WOO_SHIPPING_QUOTE_SECRET;
    const prevHub = process.env.HUB_INTERNAL_API_SECRET;
    const prevWebhook = process.env.WOOCOMMERCE_WEBHOOK_SECRET;
    const prevEmbed = process.env.GHL_EMBED_SECRET;
    process.env.PRIMEVIEW_HANDOFF_TOKEN = "will-call-zip-token";
    process.env.WOOCOMMERCE_WEBHOOK_SECRET = "webhook-must-never-bake";
    delete process.env.GHL_EMBED_SECRET;

    try {
      // Explicit env path
      process.env.WOO_SHIPPING_QUOTE_SECRET = " explicit-will-call-secret ";
      delete process.env.HUB_INTERNAL_API_SECRET;
      const explicit = resolveWooShippingQuoteSecret();
      expect(explicit.source).toBe("explicit_env");
      expect(explicit.secret).toBe("explicit-will-call-secret");

      let res = await shippingPluginGet(
        new Request(
          "http://localhost/api/partner/primeview-handoff/shipping-plugin?token=will-call-zip-token",
        ),
      );
      expect(res.status).toBe(200);
      let buf = Buffer.from(await res.arrayBuffer());
      expect(hubShippingZipContainsPhp(buf)).toBe(true);
      expect(extractPhpFromZip(buf)).toContain("explicit-will-call-secret");
      expect(extractPhpFromZip(buf)).not.toContain("webhook-must-never-bake");

      const explicitAuth = await authorizeShippingQuoteRequest(
        new Request("http://localhost/api/shipping/quote", {
          headers: { "X-CCPatio-Shipping-Secret": "explicit-will-call-secret" },
        }),
      );
      expect(explicitAuth.ok).toBe(true);

      // Derived fallback path (no WOO_SHIPPING_QUOTE_SECRET)
      delete process.env.WOO_SHIPPING_QUOTE_SECRET;
      process.env.HUB_INTERNAL_API_SECRET = "hub-internal-will-call";
      const derived = resolveWooShippingQuoteSecret();
      expect(derived.source).toBe("derived_fallback");
      expect(derived.readinessWarning).toMatch(/WOO_SHIPPING_QUOTE_SECRET unset/);

      res = await shippingPluginGet(
        new Request(
          "http://localhost/api/partner/primeview-handoff/shipping-plugin?token=will-call-zip-token",
        ),
      );
      expect(res.status).toBe(200);
      buf = Buffer.from(await res.arrayBuffer());
      const php = extractPhpFromZip(buf);
      expect(php).toContain(derived.secret);
      expect(php).not.toContain("webhook-must-never-bake");
      expect(php).not.toContain("Shipping quote service is not configured.");

      const zip = buildCcpatioHubShippingZip({
        hubUrl: "https://hub.ccpatio.com",
        sharedSecret: derived.secret,
      });
      expect(extractPhpFromZip(zip)).toContain(derived.secret);

      const derivedAuth = await authorizeShippingQuoteRequest(
        new Request("http://localhost/api/shipping/quote", {
          headers: { "X-CCPatio-Shipping-Secret": derived.secret },
        }),
      );
      expect(derivedAuth.ok).toBe(true);
      if (derivedAuth.ok) expect(derivedAuth.via).toBe("shipping_secret");
    } finally {
      if (prevPartner === undefined) delete process.env.PRIMEVIEW_HANDOFF_TOKEN;
      else process.env.PRIMEVIEW_HANDOFF_TOKEN = prevPartner;
      if (prevQuote === undefined) delete process.env.WOO_SHIPPING_QUOTE_SECRET;
      else process.env.WOO_SHIPPING_QUOTE_SECRET = prevQuote;
      if (prevHub === undefined) delete process.env.HUB_INTERNAL_API_SECRET;
      else process.env.HUB_INTERNAL_API_SECRET = prevHub;
      if (prevWebhook === undefined) delete process.env.WOOCOMMERCE_WEBHOOK_SECRET;
      else process.env.WOOCOMMERCE_WEBHOOK_SECRET = prevWebhook;
      if (prevEmbed === undefined) delete process.env.GHL_EMBED_SECRET;
      else process.env.GHL_EMBED_SECRET = prevEmbed;
    }
  });
});

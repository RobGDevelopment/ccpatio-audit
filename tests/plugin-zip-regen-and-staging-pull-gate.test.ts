/**
 * Phase A5 — plugin-zip-regen-and-staging-pull-gate
 *
 * Bump ccpatio-hub-shipping to v1.8.1 / simple-swatches-apf-yield and prove the
 * generated ZIP still carries every Track A1–A4 storefront contract.
 */
import { inflateRawSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { GET as shippingPluginGet } from "@/app/api/partner/primeview-handoff/shipping-plugin/route";
import {
  authorizeShippingQuoteRequest,
  resolveWooShippingQuoteSecret,
} from "@/server/shipping/woo-checkout-quote";
import {
  CCPATIO_HUB_SHIPPING_PHP,
  CCPATIO_HUB_SHIPPING_README,
  HUB_SHIPPING_PLUGIN_BUILD,
  HUB_SHIPPING_PLUGIN_VERSION,
  buildCcpatioHubShippingPhp,
  buildCcpatioHubShippingZip,
  hubShippingPhpHasAddonsExclusiveGuard,
  hubShippingPhpHasConditionalDektonGuard,
  hubShippingPhpHasInteractiveFabricGuard,
  hubShippingPhpHasTrackABuyerOptionsContracts,
  hubShippingPhpHasWillCallPhoenixOnlyEmergency,
  hubShippingZipContainsPhp,
  hubShippingZipFilename,
} from "@/server/shipping/woo-shipping-plugin-zip";

/** Inflate the first stored PHP entry from a PKZIP buffer (deflate method 8). */
function extractPhpFromZip(zip: Buffer): string {
  expect(zip[0]).toBe(0x50);
  expect(zip[1]).toBe(0x4b);
  // Local file header
  const nameLen = zip.readUInt16LE(26);
  const extraLen = zip.readUInt16LE(28);
  const method = zip.readUInt16LE(8);
  const compSize = zip.readUInt32LE(18);
  const dataStart = 30 + nameLen + extraLen;
  const name = zip.subarray(30, 30 + nameLen).toString("utf8");
  expect(name).toBe("ccpatio-hub-shipping/ccpatio-hub-shipping.php");
  expect(method).toBe(8);
  const compressed = zip.subarray(dataStart, dataStart + compSize);
  return inflateRawSync(compressed).toString("utf8");
}

describe("Phase A5 — plugin-zip-regen-and-staging-pull-gate", () => {
  it("bumps identifiable plugin metadata to v1.8.5 / zero-trust-simple-atc", () => {
    expect(HUB_SHIPPING_PLUGIN_VERSION).toMatch(/^1\.(0|8)\.\d+$/);
    expect(HUB_SHIPPING_PLUGIN_BUILD).toMatch(/^zero-trust/);
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain(`Version: ${HUB_SHIPPING_PLUGIN_VERSION}`);
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain(
      `CC Patio Build: ${HUB_SHIPPING_PLUGIN_BUILD}`,
    );
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain(
      `define( 'CCPATIO_HUB_SHIPPING_VERSION', '${HUB_SHIPPING_PLUGIN_VERSION}' )`,
    );
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain(
      `define( 'CCPATIO_HUB_SHIPPING_BUILD', '${HUB_SHIPPING_PLUGIN_BUILD}' )`,
    );
    expect(CCPATIO_HUB_SHIPPING_README).toContain(`Stable tag: ${HUB_SHIPPING_PLUGIN_VERSION}`);
    expect(CCPATIO_HUB_SHIPPING_README).toMatch(/zero-trust/);
    expect(CCPATIO_HUB_SHIPPING_README).toContain(
      "ccpatiodev2.primeview.com",
    );
    expect(hubShippingZipFilename()).toBe("ccpatio-hub-shipping.zip");
  });

  it("generated ZIP is valid PKZIP and embeds the bumped PHP contracts", () => {
    const zip = buildCcpatioHubShippingZip({
      hubUrl: "https://hub.ccpatio.com",
      sharedSecret: "staging-secret",
      pullToken: "staging-token",
    });
    expect(hubShippingZipContainsPhp(zip)).toBe(true);

    const php = extractPhpFromZip(zip);
    expect(php).toContain(`Version: ${HUB_SHIPPING_PLUGIN_VERSION}`);
    expect(php).toMatch(/zero-trust/);
    expect(php).toContain("https://hub.ccpatio.com");
    expect(php).toContain("staging-secret");
    expect(hubShippingPhpHasTrackABuyerOptionsContracts(php)).toBe(true);
  });

  it("baked PHP retains Will Call Phoenix-only emergency rates", () => {
    const php = buildCcpatioHubShippingPhp();
    expect(hubShippingPhpHasWillCallPhoenixOnlyEmergency(php)).toBe(true);
  });

  it("Track A1 — singleton axis prune hooks are present in PHP", () => {
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain(
      "Actively clear taxonomy term bindings for suppressed singleton axes",
    );
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain(
      "Always set variation attributes (even empty) so singleton",
    );
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain(
      "ALWAYS set_attributes (even empty) so leftover singleton Select Size",
    );
  });

  it("Track A2 — exclusive upfront-priced Hub add-ons guard is present", () => {
    expect(hubShippingPhpHasAddonsExclusiveGuard()).toBe(true);
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("(+$");
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("_ccpatio_addons_exclusive");
  });

  it("Track A3 — conditional Dekton + Hub 32 palette guard is present", () => {
    expect(hubShippingPhpHasConditionalDektonGuard()).toBe(true);
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("FIN-ESY-MIS-FLYTBL-15X30");
    expect(CCPATIO_HUB_SHIPPING_PHP).not.toContain("'Adami'");
  });

  it("Track A4 — interactive fabric color + Bone/Bronze powder guard is present", () => {
    expect(hubShippingPhpHasInteractiveFabricGuard()).toBe(true);
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("ccpatio_fabric_sku");
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("PWD-BONE");
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("PWD-OIL-RUB-BRONZE");
  });

  it("under-title .price__changing-text guidance hook is present", () => {
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("price__changing-text");
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain(
      "ccpatio_hub_subheader_price_line_script",
    );
  });

  it("aggregate Track A buyer-options contract helper passes", () => {
    expect(hubShippingPhpHasTrackABuyerOptionsContracts()).toBe(true);
  });

  it("ZIP bake uses explicit WOO_SHIPPING_QUOTE_SECRET and never embeds webhook secret", () => {
    const webhook = "webhook-must-never-bake";
    const resolved = resolveWooShippingQuoteSecret({
      WOO_SHIPPING_QUOTE_SECRET: " explicit-quote-secret ",
      WOOCOMMERCE_WEBHOOK_SECRET: webhook,
    });
    expect(resolved.source).toBe("explicit_env");
    expect(resolved.secret).toBe("explicit-quote-secret");
    expect(resolved.readinessWarning).toBeNull();

    const zip = buildCcpatioHubShippingZip({
      hubUrl: "https://hub.ccpatio.com",
      sharedSecret: resolved.secret,
      pullToken: "staging-token",
    });
    expect(zip[0]).toBe(0x50);
    expect(zip[1]).toBe(0x4b);
    const php = extractPhpFromZip(zip);
    expect(php).toContain("explicit-quote-secret");
    expect(php).not.toContain(webhook);
  });

  it("ZIP bake falls back to server-derived secret when WOO_SHIPPING_QUOTE_SECRET unset", () => {
    const webhook = "webhook-must-never-bake";
    const resolved = resolveWooShippingQuoteSecret({
      HUB_INTERNAL_API_SECRET: "hub-internal-material",
      WOOCOMMERCE_WEBHOOK_SECRET: webhook,
    });
    expect(resolved.source).toBe("derived_fallback");
    expect(resolved.secret).toMatch(/^[a-f0-9]{64}$/);
    expect(resolved.secret).not.toBe(webhook);
    expect(resolved.secret).not.toBe("hub-internal-material");
    expect(resolved.readinessWarning).toMatch(/WOO_SHIPPING_QUOTE_SECRET unset/);

    const zip = buildCcpatioHubShippingZip({
      hubUrl: "https://hub.ccpatio.com",
      sharedSecret: resolved.secret,
    });
    expect(hubShippingZipContainsPhp(zip)).toBe(true);
    const php = extractPhpFromZip(zip);
    expect(php).toContain(resolved.secret);
    expect(php).not.toContain(webhook);
  });

  it("partner shipping-plugin ZIP downloads cleanly with derived secret (never 503 not configured)", async () => {
    const prevPartner = process.env.PRIMEVIEW_HANDOFF_TOKEN;
    const prevQuote = process.env.WOO_SHIPPING_QUOTE_SECRET;
    const prevHub = process.env.HUB_INTERNAL_API_SECRET;
    const prevWebhook = process.env.WOOCOMMERCE_WEBHOOK_SECRET;
    process.env.PRIMEVIEW_HANDOFF_TOKEN = "partner-zip-derived-token";
    delete process.env.WOO_SHIPPING_QUOTE_SECRET;
    process.env.HUB_INTERNAL_API_SECRET = "hub-internal-for-zip-download";
    process.env.WOOCOMMERCE_WEBHOOK_SECRET = "webhook-must-never-bake";
    try {
      const expected = resolveWooShippingQuoteSecret();
      expect(expected.source).toBe("derived_fallback");

      const res = await shippingPluginGet(
        new Request(
          "http://localhost/api/partner/primeview-handoff/shipping-plugin?token=partner-zip-derived-token",
        ),
      );
      expect(res.status).toBe(200);
      expect(res.headers.get("Content-Type")).toMatch(/application\/zip/);
      const buf = Buffer.from(await res.arrayBuffer());
      expect(buf.subarray(0, 4).toString("binary")).toBe("PK\u0003\u0004");
      expect(hubShippingZipContainsPhp(buf)).toBe(true);
      const php = extractPhpFromZip(buf);
      expect(php).toContain(expected.secret);
      expect(php).not.toContain("webhook-must-never-bake");
      expect(php).not.toContain("Shipping quote service is not configured.");
    } finally {
      if (prevPartner === undefined) delete process.env.PRIMEVIEW_HANDOFF_TOKEN;
      else process.env.PRIMEVIEW_HANDOFF_TOKEN = prevPartner;
      if (prevQuote === undefined) delete process.env.WOO_SHIPPING_QUOTE_SECRET;
      else process.env.WOO_SHIPPING_QUOTE_SECRET = prevQuote;
      if (prevHub === undefined) delete process.env.HUB_INTERNAL_API_SECRET;
      else process.env.HUB_INTERNAL_API_SECRET = prevHub;
      if (prevWebhook === undefined) delete process.env.WOOCOMMERCE_WEBHOOK_SECRET;
      else process.env.WOOCOMMERCE_WEBHOOK_SECRET = prevWebhook;
    }
  });

  it("POST /api/shipping/quote accepts the exact X-CCPatio-Shipping-Secret baked into the ZIP", async () => {
    const prevQuote = process.env.WOO_SHIPPING_QUOTE_SECRET;
    const prevHub = process.env.HUB_INTERNAL_API_SECRET;
    const prevWebhook = process.env.WOOCOMMERCE_WEBHOOK_SECRET;
    const prevPartner = process.env.PRIMEVIEW_HANDOFF_TOKEN;
    const prevEmbed = process.env.GHL_EMBED_SECRET;
    delete process.env.WOO_SHIPPING_QUOTE_SECRET;
    process.env.HUB_INTERNAL_API_SECRET = "hub-internal-for-quote-match";
    process.env.WOOCOMMERCE_WEBHOOK_SECRET = "webhook-must-never-auth";
    delete process.env.PRIMEVIEW_HANDOFF_TOKEN;
    delete process.env.GHL_EMBED_SECRET;
    try {
      const resolved = resolveWooShippingQuoteSecret();
      expect(resolved.source).toBe("derived_fallback");
      const zip = buildCcpatioHubShippingZip({
        hubUrl: "https://hub.ccpatio.com",
        sharedSecret: resolved.secret,
      });
      const php = extractPhpFromZip(zip);
      expect(php).toContain(resolved.secret);

      const auth = await authorizeShippingQuoteRequest(
        new Request("http://localhost/api/shipping/quote", {
          headers: { "X-CCPatio-Shipping-Secret": resolved.secret },
        }),
      );
      expect(auth.ok).toBe(true);
      if (auth.ok) expect(auth.via).toBe("shipping_secret");

      const rejected = await authorizeShippingQuoteRequest(
        new Request("http://localhost/api/shipping/quote", {
          headers: { "X-CCPatio-Shipping-Secret": "webhook-must-never-auth" },
        }),
      );
      expect(rejected.ok).toBe(false);
    } finally {
      if (prevQuote === undefined) delete process.env.WOO_SHIPPING_QUOTE_SECRET;
      else process.env.WOO_SHIPPING_QUOTE_SECRET = prevQuote;
      if (prevHub === undefined) delete process.env.HUB_INTERNAL_API_SECRET;
      else process.env.HUB_INTERNAL_API_SECRET = prevHub;
      if (prevWebhook === undefined) delete process.env.WOOCOMMERCE_WEBHOOK_SECRET;
      else process.env.WOOCOMMERCE_WEBHOOK_SECRET = prevWebhook;
      if (prevPartner === undefined) delete process.env.PRIMEVIEW_HANDOFF_TOKEN;
      else process.env.PRIMEVIEW_HANDOFF_TOKEN = prevPartner;
      if (prevEmbed === undefined) delete process.env.GHL_EMBED_SECRET;
      else process.env.GHL_EMBED_SECRET = prevEmbed;
    }
  });
});

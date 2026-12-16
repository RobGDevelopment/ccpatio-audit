/**
 * Hotfix v1.8.5: zero-trust storefront Throwable guards + build meta stamp +
 * ecommerce ATC/WAPF shell CSS + image HEAD pre-flight for Woo sync.
 */
import { inflateRawSync } from "node:zlib";
import { describe, expect, it, vi } from "vitest";
import {
  CCPATIO_HUB_SHIPPING_PHP,
  CCPATIO_HUB_SHIPPING_README,
  HUB_SHIPPING_PLUGIN_BUILD,
  HUB_SHIPPING_PLUGIN_VERSION,
  buildCcpatioHubShippingZip,
  crc32,
  hubShippingPhpHasV185ZeroTrustSimpleAtc,
} from "@/server/shipping/woo-shipping-plugin-zip";
import {
  preflightWooImageUrls,
  probeRemoteImageUrl,
} from "@/server/woocommerce/woo-catalog-sync";
import { EXPECTED_HUB_VERSION } from "./helpers/expected-hub-version";

function slicePhpFn(php: string, name: string): string {
  const start = php.indexOf(`\nfunction ${name}(`);
  if (start < 0) return "";
  let depth = 0;
  let started = false;
  for (let i = start; i < php.length; i += 1) {
    const ch = php[i];
    if (ch === "{") {
      depth += 1;
      started = true;
    } else if (ch === "}") {
      depth -= 1;
      if (started && depth === 0) return php.slice(start, i + 1);
    }
  }
  return php.slice(start);
}

describe("plugin v1.8.5 — zero-trust simple ATC", () => {
  it("ships current zero-trust build (inherits v1.8.5 simple-ATC guards) with Throwable guards + build meta + shell CSS", () => {
    expect(HUB_SHIPPING_PLUGIN_VERSION).toBe(EXPECTED_HUB_VERSION);
    expect(HUB_SHIPPING_PLUGIN_BUILD).toBe("airgap-a2-ux-polish");
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain(`Version: ${HUB_SHIPPING_PLUGIN_VERSION}`);
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain(
      `define( 'CCPATIO_HUB_SHIPPING_VERSION', '${HUB_SHIPPING_PLUGIN_VERSION}' );`,
    );
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("zero-trust");
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain(
      `meta name="x-ccpatio-hub-build" content="${HUB_SHIPPING_PLUGIN_VERSION}-${HUB_SHIPPING_PLUGIN_BUILD}"`,
    );
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("function ccpatio_hub_try_action");
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("function ccpatio_hub_try_filter");
    // v1.8.6: showroom purchasable gate is fail-closed (commerce_guard); display filters stay try_filter.
    expect(
      CCPATIO_HUB_SHIPPING_PHP.includes(
        "ccpatio_hub_try_filter_commerce_guard( 'ccpatio_hub_showroom_is_purchasable'",
      ) ||
        CCPATIO_HUB_SHIPPING_PHP.includes(
          "ccpatio_hub_try_filter_closed( 'ccpatio_hub_showroom_is_purchasable'",
        ) ||
        CCPATIO_HUB_SHIPPING_PHP.includes("ccpatio_hub_try_filter( 'ccpatio_hub_showroom_is_purchasable'"),
    ).toBe(true);
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain(
      "ccpatio_hub_try_action( 'ccpatio_hub_conditional_dekton_storefront_ui'",
    );
    expect(CCPATIO_HUB_SHIPPING_README).toContain(`Stable tag: ${HUB_SHIPPING_PLUGIN_VERSION}`);
    expect(CCPATIO_HUB_SHIPPING_README).toContain("v1.8.5 (zero-trust simple ATC)");
    expect(hubShippingPhpHasV185ZeroTrustSimpleAtc()).toBe(true);

    const zt = slicePhpFn(CCPATIO_HUB_SHIPPING_PHP, "ccpatio_hub_zero_trust_build_meta");
    expect(zt).toContain(".wapf-wrapper");
    expect(zt).toContain(".single_add_to_cart_button");
    expect(zt).toContain("elementor-widget-woocommerce-product-add-to-cart");
    expect(zt).toContain("wp-block-woocommerce-add-to-cart-form");

    const dektonLabel = slicePhpFn(
      CCPATIO_HUB_SHIPPING_PHP,
      "ccpatio_hub_is_wapf_dekton_field_label",
    );
    expect(dektonLabel).toContain("dekton\\s*side\\s*arm");

    const zip = buildCcpatioHubShippingZip({
      hubUrl: "https://hub.ccpatio.com",
      sharedSecret: "verify-secret",
    });
    const storedCrc = zip.readUInt32LE(14);
    const compSize = zip.readUInt32LE(18);
    const uncompSize = zip.readUInt32LE(22);
    const nameLen = zip.readUInt16LE(26);
    const extraLen = zip.readUInt16LE(28);
    const inflated = inflateRawSync(
      zip.subarray(30 + nameLen + extraLen, 30 + nameLen + extraLen + compSize),
    );
    expect(inflated.length).toBe(uncompSize);
    expect(crc32(inflated)).toBe(storedCrc);
    expect(inflated.toString("utf8")).toContain(
      `${HUB_SHIPPING_PLUGIN_VERSION}-${HUB_SHIPPING_PLUGIN_BUILD}`,
    );
  });

  it("preflight strips 404 gallery URLs without throwing", async () => {
    const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
      const u = String(url);
      if (u.includes("dead-image")) {
        return new Response("", { status: 404, statusText: "Not Found" });
      }
      if ((init?.method ?? "GET") === "HEAD") {
        return new Response("", { status: 200 });
      }
      return new Response("x", { status: 200 });
    }) as unknown as typeof fetch;

    const dead =
      "https://www.ccpatio.com/wp-content/uploads/2026/05/booklyn-transitional-chaise-image-3-scaled-1.jpg";
    const live = "https://www.ccpatio.com/wp-content/uploads/2026/05/live-hero.jpg";
    // Force dead path via url contains dead-image for the mock.
    const deadMock =
      "https://cdn.example.test/dead-image-booklyn-transitional-chaise-image-3.jpg";

    const probeDead = await probeRemoteImageUrl(deadMock, { fetchImpl, timeoutMs: 500 });
    expect(probeDead.ok).toBe(false);
    expect(probeDead.status).toBe(404);

    const result = await preflightWooImageUrls([live, deadMock, dead], {
      fetchImpl,
      timeoutMs: 500,
    });
    expect(result.okUrls).toContain(live);
    expect(result.strippedUrls.some((u) => u.includes("dead-image"))).toBe(true);
    expect(result.warnings.length).toBeGreaterThan(0);
  });
});

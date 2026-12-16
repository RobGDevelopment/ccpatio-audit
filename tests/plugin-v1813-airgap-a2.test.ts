/**
 * v1.8.13 — hard v2 air-gap + Option A2 + Legacy-W3D Swatch Guard contracts.
 */
import { describe, expect, it } from "vitest";
import {
  CCPATIO_HUB_SHIPPING_PHP,
  CCPATIO_HUB_SHIPPING_README,
  HUB_SHIPPING_ASSET_VER,
  HUB_SHIPPING_PLUGIN_BUILD,
  HUB_SHIPPING_PLUGIN_VERSION,
  buildCcpatioHubShippingPhp,
  buildCcpatioHubShippingZip,
} from "@/server/shipping/woo-shipping-plugin-zip";
import {
  HUB_SHIPPING_ASSET_VER as CLIENT_ASSET_VER,
  HUB_SHIPPING_PLUGIN_VERSION as CLIENT_PLUGIN_VERSION,
} from "@/server/shipping/hub-shipping-plugin-version";
import { EXPECTED_HUB_VERSION, EXPECTED_ASSET_VER } from "./helpers/expected-hub-version";

describe("plugin v1.8.13 — air-gap + A2 + legacy W3D swatch guard", () => {
  const php = buildCcpatioHubShippingPhp({
    hubUrl: "https://hub.ccpatio.com",
    sharedSecret: "verify-secret",
  });

  it("ships Version 1.8.18 / airgap-a2-ux-polish (superset of v1.8.13 air-gap)", () => {
    expect(HUB_SHIPPING_PLUGIN_VERSION).toBe(EXPECTED_HUB_VERSION);
    expect(CLIENT_PLUGIN_VERSION).toBe(EXPECTED_HUB_VERSION);
    expect(HUB_SHIPPING_PLUGIN_BUILD).toBe("airgap-a2-ux-polish");
    expect(HUB_SHIPPING_ASSET_VER).toBe(EXPECTED_ASSET_VER);
    expect(CLIENT_ASSET_VER).toBe(EXPECTED_ASSET_VER);
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain(`Version: ${EXPECTED_HUB_VERSION}`);
    expect(php).toContain(`define( 'CCPATIO_HUB_SHIPPING_VERSION', '${EXPECTED_HUB_VERSION}' );`);
    expect(php).toContain("define( 'CCPATIO_HUB_SHIPPING_BUILD', 'airgap-a2-ux-polish' );");
    expect(CCPATIO_HUB_SHIPPING_README).toContain(`Stable tag: ${EXPECTED_HUB_VERSION}`);
  });

  it("hard-disables storefront v2; Optional Add-Ons live again (A2 lifted in v1.8.18)", () => {
    expect(php).toContain("define( 'CCPATIO_3D_V2_STOREFRONT_ENABLED', false );");
    expect(php).toContain("define( 'CCPATIO_STOREFRONT_ADDONS_ENABLED', true );");
    expect(php).toContain("ccpatio_hub_3d_v2_storefront_enabled");
    expect(php).toContain("if ( ! ccpatio_hub_3d_v2_storefront_enabled() )");
    expect(php).toContain("CCPATIO_STOREFRONT_ADDONS_ENABLED");
    expect(php).toMatch(/ignore v2/i);
    // Mobile bridge must not treat q===v2 as force-on
    expect(php).not.toContain('if(q==="v2")return true;');
  });

  it("includes Legacy-W3D Swatch Guard for metallic hires + light texture reapply", () => {
    expect(php).toContain("ccpatio_hub_legacy_w3d_swatch_guard");
    expect(php).toContain("ccpatio-legacy-w3d-swatch-guard");
    expect(php).toContain("metallic_single_map");
    expect(php).toContain("bronze_v2_seamless_2048");
    expect(php).toContain("data-w3d-hires");
    expect(php).toContain("applySwatchTexture");
  });

  it("keeps shipping quote + HPOS contracts", () => {
    expect(php).toContain("/api/shipping/quote");
    expect(php).toContain("FeaturesUtil");
    expect(php).toContain("custom_order_tables");
  });

  it("packages POSIX zip with top-level ccpatio-hub-shipping/ prefix", () => {
    const zip = buildCcpatioHubShippingZip();
    expect(zip.length).toBeGreaterThan(10_000);
    expect(zip.readUInt32LE(0)).toBe(0x04034b50);
    const names: string[] = [];
    let offset = 0;
    while (offset + 30 < zip.length) {
      if (zip.readUInt32LE(offset) !== 0x04034b50) break;
      const nameLen = zip.readUInt16LE(offset + 26);
      const extraLen = zip.readUInt16LE(offset + 28);
      const compSize = zip.readUInt32LE(offset + 18);
      names.push(zip.slice(offset + 30, offset + 30 + nameLen).toString("utf8"));
      offset += 30 + nameLen + extraLen + compSize;
    }
    expect(names[0]).toBe("ccpatio-hub-shipping/ccpatio-hub-shipping.php");
    expect(names.every((n) => n.startsWith("ccpatio-hub-shipping/"))).toBe(true);
    expect(names.some((n) => n.includes("\\"))).toBe(false);
  });
});

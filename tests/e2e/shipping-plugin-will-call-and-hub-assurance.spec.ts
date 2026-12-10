import { expect, test } from "@playwright/test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  HUB_SHIPPING_PLUGIN_BUILD,
  HUB_SHIPPING_PLUGIN_VERSION,
} from "@/server/shipping/woo-shipping-plugin-zip";

/**
 * Contract e2e: generated plugin + shipping console reflect Will Call Phoenix-only (v1.8.1).
 * Does not hit live WordPress — proves Hub artifact / UI wiring for Yardi redeploy.
 */
test.describe("shipping-plugin-will-call-and-hub-assurance", () => {
  test("plugin PHP emergency path is Phoenix Will Call only with v1.8.1 build stamp", () => {
    const src = readFileSync(
      join(process.cwd(), "src/server/shipping/woo-shipping-plugin-zip.ts"),
      "utf8",
    );
    expect(src).toContain(`HUB_SHIPPING_PLUGIN_VERSION = "${HUB_SHIPPING_PLUGIN_VERSION}"`);
    expect(src).toContain(`HUB_SHIPPING_PLUGIN_BUILD = "${HUB_SHIPPING_PLUGIN_BUILD}"`);
    expect(src).toContain(`Version: ${HUB_SHIPPING_PLUGIN_VERSION}`);
    expect(src).toMatch(/zero-trust/);
    expect(src).toContain("resolve_hub_url");
    expect(src).toContain("resolve_shared_secret");

    const emergencyIdx = src.indexOf("function add_emergency_checkout_rates");
    expect(emergencyIdx).toBeGreaterThan(0);
    const calculateIdx = src.indexOf("function calculate_shipping", emergencyIdx);
    const block = src.slice(emergencyIdx, calculateIdx);
    expect(block).toContain("ccpatio_willcall_factory_phoenix");
    expect(block).toContain("Will Call — Factory Phoenix, Arizona (85043)");
    expect(block).not.toContain("ccpatio_pickup_scottsdale");
    expect(block).not.toContain("ccpatio_pickup_solana");
  });

  test("shipping console download CTA and active methods are v1.8.1 Will Call-only", () => {
    const ui = readFileSync(
      join(process.cwd(), "src/components/shipping/ShippingTaxjarConsole.tsx"),
      "utf8",
    );
    expect(ui).toContain(`Download ccpatio-hub-shipping.zip (v${HUB_SHIPPING_PLUGIN_VERSION}`);
    expect(ui).toContain("ccpatio_willcall_factory_phoenix");
    expect(ui).toContain("method-showroom-pickups-retired");
    expect(ui).not.toContain('id: "ccpatio_pickup_scottsdale"');
    expect(ui).not.toContain('id: "ccpatio_pickup_solana"');
  });
});

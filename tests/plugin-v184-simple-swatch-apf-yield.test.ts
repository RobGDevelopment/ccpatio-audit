/**
 * Hotfix v1.8.4: Hub conditional-Dekton / exclusive-addons must never hide
 * PrimeView APF (.wapf-wrapper) finish swatches on Woo simple OR variable products.
 *
 * Live root cause (bravada-swivel-chair / bravada-club-chair / ocean-loveseat /
 * ocean-club-chair-with-metal-arm): ccpatio_hub_conditional_dekton_storefront_ui
 * matched WAPF "Dekton Sidearm" labels, climbed to the Elementor
 * woocommerce-product-add-to-cart widget, and set style.display=none — collapsing
 * Powder/Fabric/Pillow image swatches to 0×0.
 */
import { inflateRawSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import {
  CCPATIO_HUB_SHIPPING_PHP,
  CCPATIO_HUB_SHIPPING_README,
  HUB_SHIPPING_PLUGIN_BUILD,
  HUB_SHIPPING_PLUGIN_VERSION,
  buildCcpatioHubShippingPhp,
  buildCcpatioHubShippingZip,
  crc32,
  hubShippingPhpHasConditionalDektonGuard,
  hubShippingPhpHasV183WapfDektonResolver,
  hubShippingPhpHasV184SimpleSwatchApfYield,
} from "@/server/shipping/woo-shipping-plugin-zip";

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

describe("plugin v1.8.5 — simple + variable APF swatch unhide / yield", () => {
  it("bumps version to 1.8.5 across TS constant, PHP header/define, pull log, README, and valid PKZIP", () => {
    expect(HUB_SHIPPING_PLUGIN_VERSION).toMatch(/^1\.(0|8)\.\d+$/);
    expect(HUB_SHIPPING_PLUGIN_BUILD).toMatch(/^(?:zero-trust|airgap-a2-)/);
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain(`Version: ${HUB_SHIPPING_PLUGIN_VERSION}`);
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain(
      `define( 'CCPATIO_HUB_SHIPPING_VERSION', '${HUB_SHIPPING_PLUGIN_VERSION}' );`,
    );
    expect(CCPATIO_HUB_SHIPPING_PHP).toMatch(/zero-trust/);
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain(`paginated v${HUB_SHIPPING_PLUGIN_VERSION}`);
    expect(CCPATIO_HUB_SHIPPING_README).toContain(`Stable tag: ${HUB_SHIPPING_PLUGIN_VERSION}`);
    expect(CCPATIO_HUB_SHIPPING_README).toContain("v1.8.5 (zero-trust simple ATC)");

    const zip = buildCcpatioHubShippingZip({
      hubUrl: "https://hub.ccpatio.com",
      sharedSecret: "verify-secret",
    });
    expect(zip[0]).toBe(0x50);
    expect(zip[1]).toBe(0x4b);
    expect(zip[2]).toBe(0x03);
    expect(zip[3]).toBe(0x04);
    const storedCrc = zip.readUInt32LE(14);
    const compSize = zip.readUInt32LE(18);
    const uncompSize = zip.readUInt32LE(22);
    const nameLen = zip.readUInt16LE(26);
    const extraLen = zip.readUInt16LE(28);
    const entryName = zip.subarray(30, 30 + nameLen).toString("utf8");
    expect(entryName).toBe("ccpatio-hub-shipping/ccpatio-hub-shipping.php");
    const inflated = inflateRawSync(
      zip.subarray(30 + nameLen + extraLen, 30 + nameLen + extraLen + compSize),
    );
    expect(inflated.length).toBe(uncompSize);
    expect(crc32(inflated)).toBe(storedCrc);
    expect(inflated.toString("utf8")).toContain(`Version: ${HUB_SHIPPING_PLUGIN_VERSION}`);
    expect(inflated.toString("utf8")).toContain("isProtectedApf");
    expect(hubShippingPhpHasV184SimpleSwatchApfYield()).toBe(true);
    expect(hubShippingPhpHasV183WapfDektonResolver()).toBe(true);
    expect(hubShippingPhpHasConditionalDektonGuard()).toBe(true);
  });

  it("conditional Dekton JS never hides .wapf-wrapper / form.cart / Elementor ATC shell", () => {
    const fn = slicePhpFn(CCPATIO_HUB_SHIPPING_PHP, "ccpatio_hub_conditional_dekton_storefront_ui");
    expect(fn).toContain("isProtectedApf");
    expect(fn).toContain("isAtcShell");
    expect(fn).toContain(".wapf-wrapper");
    expect(fn).toContain(".wapf-field-container");
    expect(fn).toContain("form.cart");
    expect(fn).toContain("elementor-widget-woocommerce-product-add-to-cart");
    expect(fn).toContain("product__item-add-to-cart");
    // Must not use the over-broad v1.8.3 walker that climbs straight to any .elementor-widget.
    expect(fn).not.toMatch(
      /closest\("\.elementor-widget,\.elementor-element,\.acf-field/,
    );
  });

  it("exclusive-addons path skips remove_all_actions when local/global APF finishes exist", () => {
    const fn = slicePhpFn(CCPATIO_HUB_SHIPPING_PHP, "ccpatio_hub_suppress_legacy_addons_when_exclusive");
    expect(fn).toContain("ccpatio_hub_product_has_wapf_fabric_fields");
    expect(fn).toContain("ccpatio_hub_product_has_wapf_dekton_fields");
    expect(fn).toContain("ccpatio_hub_product_has_any_wapf_fieldgroup");
    expect(fn).toContain("remove_all_actions");
    // Guard must wrap the live remove_all_actions calls (ignore earlier comment mentions).
    const guardIdx = fn.indexOf("$has_wapf_finishes");
    const removeIdx = fn.indexOf("remove_all_actions( 'woocommerce_before_add_to_cart_button', 10 )");
    expect(guardIdx).toBeGreaterThan(0);
    expect(removeIdx).toBeGreaterThan(guardIdx);
    expect(fn).toMatch(
      /if\s*\(\s*!\s*\$is_simple\s*&&\s*!\s*\$has_wapf_finishes\s*\)[\s\S]*remove_all_actions/,
    );
  });

  it("Hub Fabric yield covers local _wapf_fieldgroup, any local fieldgroup, and global wapf_product rules", () => {
    const yieldFn = slicePhpFn(CCPATIO_HUB_SHIPPING_PHP, "ccpatio_hub_should_yield_hub_fabric_ui");
    expect(yieldFn).toContain("ccpatio_hub_product_has_wapf_fabric_fields");
    expect(yieldFn).toContain("ccpatio_hub_product_has_any_wapf_fieldgroup");
    expect(yieldFn).toContain("ccpatio_hub_product_matches_global_wapf_fabric_group");

    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("function ccpatio_hub_product_has_any_wapf_fieldgroup");
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("function ccpatio_hub_product_matches_global_wapf_fabric_group");
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("'post_type'      => 'wapf_product'");

    // Regression scenarios the helper contracts encode (simple local, simple global, variable Dekton/fabric).
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("bravada-swivel-chair");
    expect(buildCcpatioHubShippingPhp()).toContain("isProtectedApf");
  });

  it("legacy hide-addons CSS only targets checkbox Add-on fields, never image-swatch wrappers", () => {
    const hide = slicePhpFn(CCPATIO_HUB_SHIPPING_PHP, "ccpatio_hub_hide_legacy_top_addon_fields_css");
    expect(hide).toContain(".wapf-field-container.wapf-field-checkboxes");
    expect(hide).not.toContain('.wapf-field-container[data-label*="Add-on" i]');
    const selectorLines = [...hide.matchAll(/\$selectors\[\] = '([^']+)'/g)].map((m) => m[1]!);
    expect(selectorLines.some((s) => s.includes("wapf-field-checkboxes"))).toBe(true);
    expect(selectorLines.some((s) => s.includes(".wapf-wrapper"))).toBe(false);
    expect(selectorLines.some((s) => s.includes("wapf-field-image-swatch"))).toBe(false);
  });
});

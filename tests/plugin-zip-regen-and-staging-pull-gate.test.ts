/**
 * Phase A5 — plugin-zip-regen-and-staging-pull-gate
 *
 * Bump ccpatio-hub-shipping to v1.7.0 / buyer-options-ssot and prove the
 * generated ZIP still carries every Track A1–A4 storefront contract.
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
  it("bumps identifiable plugin metadata to v1.7.0 / buyer-options-ssot", () => {
    expect(HUB_SHIPPING_PLUGIN_VERSION).toBe("1.7.0");
    expect(HUB_SHIPPING_PLUGIN_BUILD).toBe("buyer-options-ssot");
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("Version: 1.7.0");
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain(
      "CC Patio Build: buyer-options-ssot",
    );
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain(
      "define( 'CCPATIO_HUB_SHIPPING_VERSION', '1.7.0' )",
    );
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain(
      "define( 'CCPATIO_HUB_SHIPPING_BUILD', 'buyer-options-ssot' )",
    );
    expect(CCPATIO_HUB_SHIPPING_README).toContain("Stable tag: 1.7.0");
    expect(CCPATIO_HUB_SHIPPING_README).toContain("buyer-options-ssot");
    expect(CCPATIO_HUB_SHIPPING_README).toContain(
      "ccpatiodesign2.primeview.com",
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
    expect(php).toContain("Version: 1.7.0");
    expect(php).toContain("buyer-options-ssot");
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
});

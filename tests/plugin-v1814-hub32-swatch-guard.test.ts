/**
 * v1.8.16 — Hub-32 deterministic Swatch Guard + preserved v1.8.13 air-gap/A2/poison stripper.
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

describe("plugin v1.8.16 — hub32 swatch guard + air-gap/A2", () => {
  const php = buildCcpatioHubShippingPhp({
    hubUrl: "https://hub.ccpatio.com",
    sharedSecret: "verify-secret",
  });

  it("ships Version 1.8.16 / airgap-a2-ux-polish", () => {
    expect(HUB_SHIPPING_PLUGIN_VERSION).toBe("1.8.16");
    expect(CLIENT_PLUGIN_VERSION).toBe("1.8.16");
    expect(HUB_SHIPPING_PLUGIN_BUILD).toBe("airgap-a2-ux-polish");
    expect(HUB_SHIPPING_ASSET_VER).toBe("1.8.16-ux");
    expect(CLIENT_ASSET_VER).toBe("1.8.16-ux");
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("Version: 1.8.16");
    expect(php).toContain("define( 'CCPATIO_HUB_SHIPPING_VERSION', '1.8.16' );");
    expect(php).toContain("define( 'CCPATIO_HUB_SHIPPING_BUILD', 'airgap-a2-ux-polish' );");
    expect(php).toContain('content="1.8.16-airgap-a2-ux-polish"');
    expect(CCPATIO_HUB_SHIPPING_README).toContain("Stable tag: 1.8.16");
  });

  it("embeds Hub-32 label/id/hash → 2048 map and bind lifecycle hooks", () => {
    expect(php).toContain("precise fawn");
    expect(php).toContain("byLabel");
    expect(php).toContain("by512Id");
    expect(php).toContain("byHash8");
    expect(php).toContain("FAB-PRE-FAW-precise-fawn-c7d8776b-2048.jpg");
    expect(php).toContain('document.addEventListener("pointerdown",onPick,true)');
    expect(php).toContain('document.addEventListener("mousedown",onPick,true)');
    expect(php).toContain('document.addEventListener("click",onPick,true)');
    expect(php).toContain('document.addEventListener("change",onPick,true)');
    expect(php).toContain("MutationObserver");
    expect(php).toContain(".wapf-swatch--image");
    expect(php).toContain("data-zoom-url");
    expect(php).toContain("data-w3d-hires");
  });

  it("keeps poison stripper + air-gap + A2", () => {
    expect(php).toContain("metallic_single_map");
    expect(php).toContain("bronze_v2_seamless_2048");
    expect(php).toContain("define( 'CCPATIO_3D_V2_STOREFRONT_ENABLED', false );");
    expect(php).toContain("define( 'CCPATIO_STOREFRONT_ADDONS_ENABLED', false );");
    expect(php).not.toContain('if(q==="v2")return true;');
  });

  it("embeds v1.8.16 UX polish module contracts", () => {
    expect(php).toContain('id="ccpatio-v1816-ux-polish"');
    expect(php).toContain("cc-suppress-swatch-zoom");
    expect(php).toContain("zeroEmissiveScene");
    expect(php).toContain("maxPinY");
    expect(php).toContain("enableStickyDesktop");
    expect(php).toContain("pinAccessiBe");
    expect(php).toContain("cc-mobile-3d-scroll-guard");
    expect(php).toContain("Starting at ");
    expect(php).toContain("dedupe30812");
    expect(php).toContain("ccpatio_hub_v1815_normalize_upload_url");
    expect(php).toContain("Molded Finish");
    expect(php).toContain("without optional 4");
    // Hang-prevention: no continuous document.body MO; media MO auto-kills
    expect(php).toContain("scheduleUxRefresh");
    expect(php).toContain("killMediaMo");
    expect(php).toContain("armMediaMo");
    expect(php).toContain("cleanVariationLabel");
    expect(php).toContain(".wttw");
    expect(php).toContain("data-cc-v1815-totals-busy");
    expect(php).not.toContain('qsa("button,a,span")');
    expect(php).not.toContain("_uxMo.observe(document.body");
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

/**
 * PR #31 — Mobile 3D gallery activator bridge inside ccpatio-hub-shipping v1.8.11.
 */
import { describe, expect, it } from "vitest";
import {
  CCPATIO_HUB_SHIPPING_PHP,
  CCPATIO_HUB_SHIPPING_README,
  HUB_SHIPPING_PLUGIN_BUILD,
  HUB_SHIPPING_PLUGIN_VERSION,
  buildCcpatioHubShippingZip,
} from "@/server/shipping/woo-shipping-plugin-zip";
import { HUB_SHIPPING_PLUGIN_VERSION as CLIENT_PLUGIN_VERSION } from "@/server/shipping/hub-shipping-plugin-version";
import { EXPECTED_HUB_VERSION } from "./helpers/expected-hub-version";

describe("PR #31 mobile 3D gallery bridge", () => {
  it("keeps Version 1.8.20 and stamps airgap-a2-ux-polish build", () => {
    expect(HUB_SHIPPING_PLUGIN_VERSION).toBe(EXPECTED_HUB_VERSION);
    expect(CLIENT_PLUGIN_VERSION).toBe(EXPECTED_HUB_VERSION);
    expect(HUB_SHIPPING_PLUGIN_BUILD).toBe("airgap-a2-ux-polish");
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain(
      "define( 'CCPATIO_HUB_SHIPPING_BUILD', 'airgap-a2-ux-polish' )",
    );
    expect(CCPATIO_HUB_SHIPPING_README).toContain("airgap-a2-ux-polish");
  });

  it("ships mobile View in 3D / Back to Photos bridge gated for ≤991px", () => {
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("ccpatio_hub_mobile_3d_gallery_bridge");
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("ccpatio-mobile-3d-toggle");
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("View in 3D");
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("Back to Photos");
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("max-width:991px");
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("hub_glb_v2");
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("w3d-gallery-thumb");
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("pickVisibleGallery");
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain('dispatchEvent(new Event("resize"))');
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("min-height:40px");
    // PR #54: v2/hub_glb_v2 keeps photo <-> 3D toggle (no early skip).
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("isV2Engine");
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("ccpatio-3d-stage-photos-mode");
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("ccpatio-v2-3d-active");
    expect(CCPATIO_HUB_SHIPPING_PHP).not.toContain(
      "Disabled when future _ccpatio_3d_engine === hub_glb_v2 takes over",
    );
  });

  it("emits unified ccpatio:addon-change from pillow/add-on UI", () => {
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain('CustomEvent("ccpatio:addon-change"');
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("emitAddonChange");
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain('source:"addons"');
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain('source:"pillow-fabric"');
  });

  it("builds POSIX-only connector zip entries", () => {
    const zip = buildCcpatioHubShippingZip();
    const names: string[] = [];
    let offset = 0;
    while (offset + 30 < zip.length) {
      const sig = zip.readUInt32LE(offset);
      if (sig !== 0x04034b50) break;
      const nameLen = zip.readUInt16LE(offset + 26);
      const extraLen = zip.readUInt16LE(offset + 28);
      const compSize = zip.readUInt32LE(offset + 18);
      const name = zip.subarray(offset + 30, offset + 30 + nameLen).toString("utf8");
      names.push(name);
      offset += 30 + nameLen + extraLen + compSize;
    }
    expect(names.length).toBeGreaterThan(0);
    expect(names.every((n) => n.includes("/") && !n.includes("\\"))).toBe(true);
    expect(names).toContain("ccpatio-hub-shipping/ccpatio-hub-shipping.php");
  });
});

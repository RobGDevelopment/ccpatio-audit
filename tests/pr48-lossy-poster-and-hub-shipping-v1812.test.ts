/**
 * PR #48 — lossy hero poster Gate A bounds + ccpatio-hub-shipping v1.8.12 contracts.
 */
import { describe, expect, it } from "vitest";
import { evaluateGateA } from "@/server/cad/gateA";
import { FINISHER_V21_CONTRACT } from "@/server/cad/v2CandidatePaths";
import {
  CCPATIO_HUB_SHIPPING_PHP,
  CCPATIO_HUB_SHIPPING_README,
  HUB_SHIPPING_ASSET_VER,
  HUB_SHIPPING_PLUGIN_BUILD,
  HUB_SHIPPING_PLUGIN_VERSION,
  buildCcpatioHubShippingZip,
  hubShippingPhpHasV186ZeroTrust,
} from "@/server/shipping/woo-shipping-plugin-zip";
import {
  HUB_SHIPPING_ASSET_VER as CLIENT_ASSET_VER,
  HUB_SHIPPING_PLUGIN_VERSION as CLIENT_PLUGIN_VERSION,
} from "@/server/shipping/hub-shipping-plugin-version";
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { EXPECTED_HUB_VERSION, EXPECTED_ASSET_VER, EXPECTED_BUILD } from "./helpers/expected-hub-version";

describe("PR #48 — Gate A two-sided hero poster byte gate", () => {
  it("locks 15_000 ≤ poster ≤ 120_000 in Finisher contract", () => {
    expect(FINISHER_V21_CONTRACT.gateA.heroPosterMinBytes).toBe(15_000);
    expect(FINISHER_V21_CONTRACT.gateA.heroPosterMaxBytes).toBe(120_000);
    expect(FINISHER_V21_CONTRACT.gateA.heroPosterWebpQuality).toBe(80);
  });

  it("fails blank clip (<15 KB) and lossless LCP bomb (>120 KB)", () => {
    const blank = evaluateGateA({
      sku: "FIN-TJM-TAB",
      targetLwh: [18, 18, 16],
      measuredLwh: [18, 18, 16],
      minY: 0.02,
      uv: { hasTexcoord0: true, hasTexcoord1: true },
      heroPoster: { bytes: 3_476, uniformLuminance: true },
    });
    expect(blank.ok).toBe(false);
    expect(blank.errors.some((e) => e.includes("hero_poster_too_small"))).toBe(
      true,
    );

    const bomb = evaluateGateA({
      sku: "FIN-OCN-SOF-72X38",
      targetLwh: [72, 38, 33],
      measuredLwh: [72, 38, 33],
      minY: 0.01,
      uv: { hasTexcoord0: true, hasTexcoord1: true },
      heroPoster: { bytes: 1_800_000, uniformLuminance: false },
    });
    expect(bomb.ok).toBe(false);
    expect(bomb.errors.some((e) => e.includes("hero_poster_too_large"))).toBe(
      true,
    );

    const ok = evaluateGateA({
      sku: "FIN-BRV-COF-TAB-28X42",
      targetLwh: [42, 28, 17],
      measuredLwh: [42, 28, 17],
      minY: 0.01,
      uv: { hasTexcoord0: true, hasTexcoord1: true },
      heroPoster: { bytes: 65_000, uniformLuminance: false },
    });
    expect(ok.ok).toBe(true);
  });
});

describe("PR #48 — ccpatio-hub-shipping v1.8.12 storefront bridge", () => {
  it("ships Version 1.8.13 / airgap-a2-ux-polish build stamp", () => {
    expect(HUB_SHIPPING_PLUGIN_VERSION).toBe(EXPECTED_HUB_VERSION);
    expect(CLIENT_PLUGIN_VERSION).toBe(EXPECTED_HUB_VERSION);
    expect(HUB_SHIPPING_PLUGIN_BUILD).toBe("airgap-a2-ux-polish");
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain(`Version: ${EXPECTED_HUB_VERSION}`);
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain(
      `define( 'CCPATIO_HUB_SHIPPING_VERSION', '${EXPECTED_HUB_VERSION}' )`,
    );
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain(
      "define( 'CCPATIO_HUB_SHIPPING_BUILD', 'airgap-a2-ux-polish' )",
    );
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain(
      `content="${EXPECTED_HUB_VERSION}-${EXPECTED_BUILD}"`,
    );
    expect(CCPATIO_HUB_SHIPPING_README).toContain(`Stable tag: ${EXPECTED_HUB_VERSION}`);
  });

  it("keeps hub-zero-trust commerce_guard contracts green", () => {
    expect(hubShippingPhpHasV186ZeroTrust()).toBe(true);
  });

  it("routes v2 via engine meta + ?cc3d_preview without deleting _w3d_model_url", () => {
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("ccpatio_hub_3d_should_boot_v2");
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("ccpatio_hub_filter_w3d_enabled_meta");
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("get_post_metadata");
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("_w3d_enabled");
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("cc3d_preview");
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("hub_glb_v2");
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("nitropack_sdk_purge");
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("data-nitro-exclude");
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("ccpatio-3d-bridge");
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain(
      "assets/js/ccpatio-viewer-3d.v1.8.12.js",
    );
  });

  it("upgrades Additional Pillow tray copy + 72×72 weave preview", () => {
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("Additional Throw Pillows");
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("Additional Pillow Fabric");
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain(
      "Optional extra accent pillows beyond any standard pillows included above",
    );
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("ccpatio-pillow-fabric-preview-card");
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("width:72px;height:72px");
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("ccpatio-pillow-fabric-preview-loupe");
  });

  it("bundles viewer + bridge JS into POSIX zip paths", () => {
    const viewerPath = join(
      process.cwd(),
      "src/server/shipping/assets/ccpatio-viewer-3d.v1.8.12.js",
    );
    const bridgePath = join(
      process.cwd(),
      "src/server/shipping/assets/ccpatio-3d-bridge.v1.8.12.js",
    );
    expect(existsSync(viewerPath)).toBe(true);
    expect(existsSync(bridgePath)).toBe(true);
    expect(readFileSync(viewerPath).byteLength).toBeGreaterThan(50_000);

    const zip = buildCcpatioHubShippingZip();
    const names: string[] = [];
    let offset = 0;
    while (offset + 30 < zip.length) {
      const sig = zip.readUInt32LE(offset);
      if (sig !== 0x04034b50) break;
      const nameLen = zip.readUInt16LE(offset + 26);
      const extraLen = zip.readUInt16LE(offset + 28);
      const compSize = zip.readUInt32LE(offset + 18);
      const name = zip
        .subarray(offset + 30, offset + 30 + nameLen)
        .toString("utf8");
      names.push(name);
      offset += 30 + nameLen + extraLen + compSize;
    }
    expect(names).toContain("ccpatio-hub-shipping/ccpatio-hub-shipping.php");
    expect(names).toContain(
      "ccpatio-hub-shipping/assets/js/ccpatio-viewer-3d.v1.8.12.js",
    );
    expect(names).toContain(
      "ccpatio-hub-shipping/assets/js/ccpatio-3d-bridge.v1.8.12.js",
    );
    expect(names).toContain(
      "ccpatio-hub-shipping/assets/basis/basis_transcoder.js",
    );
    expect(names).toContain(
      "ccpatio-hub-shipping/assets/basis/basis_transcoder.wasm",
    );
    expect(names.every((n) => n.includes("/") && !n.includes("\\"))).toBe(true);
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain(
      "assets/basis/basis_transcoder.wasm",
    );
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("'decoderPath'");
    expect(CCPATIO_HUB_SHIPPING_PHP).not.toContain(
      "/viewer-3d/basis/basis_transcoder.wasm",
    );
    // Hub HDR lives under public/3d/hdri (never /studio/hdri).
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("/3d/hdri/studio_showroom.hdr");
    expect(CCPATIO_HUB_SHIPPING_PHP).not.toContain("/studio/hdri/studio_showroom.hdr");
    // Nitro may fire footer scripts after DOMContentLoaded — readyState-safe boot.
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain('document.readyState==="loading"');
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("setTimeout(boot,1200)");
    // Cache-bust stamp after PR #54 merge so CDN/Nitro never serve pre-fix JS.
    expect(HUB_SHIPPING_ASSET_VER).toBe(EXPECTED_ASSET_VER);
    expect(CLIENT_ASSET_VER).toBe(EXPECTED_ASSET_VER);
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain(
      `define( 'CCPATIO_HUB_SHIPPING_ASSET_VER', '${EXPECTED_ASSET_VER}' )`,
    );
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("add_query_arg( 'ver', $asset_ver");
  });

  it("bridge hydrates glb/poster/ao from Hub public manifest (zero Woo writes)", () => {
    const bridge = readFileSync(
      join(process.cwd(), "src/server/shipping/assets/ccpatio-3d-bridge.v1.8.12.js"),
      "utf8",
    );
    expect(bridge).toContain("hydrateCfgFromHub");
    expect(bridge).toContain("publicManifest");
    expect(bridge).toContain("aoKtx2Url");
    expect(bridge).toContain("scottsdale_patio_sun");
    expect(bridge).toContain("studio_showroom");
  });

  it("mirrors basis transcoder under Hub public/viewer-3d/basis", () => {
    const js = join(process.cwd(), "public/viewer-3d/basis/basis_transcoder.js");
    const wasm = join(
      process.cwd(),
      "public/viewer-3d/basis/basis_transcoder.wasm",
    );
    expect(existsSync(js)).toBe(true);
    expect(existsSync(wasm)).toBe(true);
    expect(readFileSync(wasm).byteLength).toBeGreaterThan(100_000);
    const magic = readFileSync(wasm).subarray(0, 4);
    expect([...magic]).toEqual([0x00, 0x61, 0x73, 0x6d]);
  });
});

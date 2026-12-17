/**
 * Write ccpatio-hub-shipping-v1.8.18.zip to Downloads + reports/hub-shipping-v1818 with POSIX paths.
 * The certified v1.8.17 (reports/track1-v1815-final) and v1.8.16 rollback ZIPs are never touched.
 *
 *   npx tsx scripts/ops/write-hub-shipping-v1818-zip.ts
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  buildCcpatioHubShippingZip,
  buildCcpatioHubShippingPhp,
  HUB_SHIPPING_PLUGIN_VERSION,
  HUB_SHIPPING_PLUGIN_BUILD,
  HUB_SHIPPING_ASSET_VER,
  V1818_FAB_ASSETS,
} from "../../src/server/shipping/woo-shipping-plugin-zip";

function listZipEntries(buf: Buffer): string[] {
  const names: string[] = [];
  let offset = 0;
  while (offset + 30 < buf.length) {
    const sig = buf.readUInt32LE(offset);
    if (sig !== 0x04034b50) break;
    const nameLen = buf.readUInt16LE(offset + 26);
    const extraLen = buf.readUInt16LE(offset + 28);
    const compSize = buf.readUInt32LE(offset + 18);
    names.push(buf.subarray(offset + 30, offset + 30 + nameLen).toString("utf8"));
    offset += 30 + nameLen + extraLen + compSize;
  }
  return names;
}

function assertContract(php: string): void {
  const must: Array<[string, string]> = [
    ["Version: 1.8.18", "PHP Version header 1.8.18"],
    ["define( 'CCPATIO_HUB_SHIPPING_VERSION', '1.8.18' );", "version define"],
    ['content="1.8.18-airgap-a2-ux-polish"', "x-ccpatio-hub-build stamp"],
    ['window.__ccpatioUxPolish="1.8.18-airgap-a2-ux-polish"', "UX polish stamp"],
    ["define( 'CCPATIO_3D_V2_STOREFRONT_ENABLED', false );", "v2 air-gap"],
    ["define( 'CCPATIO_STOREFRONT_ADDONS_ENABLED', true );", "Hub Optional Add-Ons live (A2 lifted)"],
    ["if ( $has_throw_pillow_addon ) {", "throw-pillow subtitle guard"],
    ["if ( empty( $visible_addons ) ) {", "no tray when 0 visible rows"],
    ["'ADDON-DEKTON-SIDEARM' === $sku", "ADDON-DEKTON-SIDEARM requires Dekton"],
    ['id="ccpatio-hub-dup-addon-guard"', "duplicate-only legacy add-on guard"],
    ["data-texture-url=", "accent pillow 2048px texture mapping"],
    ["onPillowFabric", "ccpatio:pillow-fabric -> applyPillowTexture"],
    ["c.minDistance=floor", "camera minDistance clamp"],
    ["var floor=1.12*maxHalf", "camera clamp 1.12 x max half-extent"],
    ["function ccpatio_hub_v1818_w3d_self_heal()", "_w3d_* self-heal"],
    ["'ccpatio_v1818_w3d_restore_v1'", "self-heal option guard"],
    ["templateDetails.cloneNode(true)", "Warranty clones a full <details>"],
    ["data-ccpatio-hub-care-native", "Care left native"],
    ["elementor/frontend/the_content", "server-side stale-copy filter"],
    ["ccpatio_hub_v1818_stale_copy_engine_js()", "client stale-copy engine"],
    ['"FAB-CAB-CLA":6.81', "Cabana Classic tile 6.81in"],
    ["function swapChip(sw,thumb)", "FAB chip swap to 512px Supabase thumbs"],
    ["installHubCors", "Hub32 CORS guard"],
    ['crossOrigin="anonymous"', "crossOrigin anonymous"],
    ["ccpatio-v1816-ux-polish", "UX polish module"],
    ["metallic_single_map", "poison stripper"],
    ["pinAccessiBe", "AccessiBe mobile pin"],
    ["define( 'CCPATIO_LEGACY_MOBILE_3D_BRIDGE_ENABLED', false );", "legacy mobile .obj bridge off (Optimizex native)"],
    ["'var v2=isV2Engine();' . ( $legacy_bridge ? '' : 'if(!v2)return;' )", "legacy !v2 bridge early-return"],
    ["'if(!isV2Engine())return;'", "mobileScrollTrap !isV2Engine early-return"],
  ];
  for (const [needle, label] of must) {
    if (!php.includes(needle)) throw new Error(`PHP missing ${label}: ${needle}`);
  }
  const mustNot: Array<[string | RegExp, string]> = [
    ["define( 'CCPATIO_STOREFRONT_ADDONS_ENABLED', false );", "A2 add-ons hide"],
    [/wpautop\( esc_html\( \$(materials|warranty)/, "esc_html double-escape before wpautop"],
    ["data-ccpatio-replaced-care", "Care .e-con hiding"],
    [/texture-2048\.jpg\?v=/, "fixed-path ?v= fabric URL (CDN-poisonable)"],
    ["87726c29", "stale run2 POS-SAP hash"],
  ];
  for (const [needle, label] of mustNot) {
    if (typeof needle === "string" ? php.includes(needle) : needle.test(php)) throw new Error(`PHP still has ${label}`);
  }
  for (const [sku, urls] of Object.entries(V1818_FAB_ASSETS)) {
    if (!php.includes(urls.texture)) throw new Error(`PHP missing content-addressed texture for ${sku}`);
  }
}

function main() {
  const hubShippingPluginVersion: string = HUB_SHIPPING_PLUGIN_VERSION;
  if (hubShippingPluginVersion !== "1.8.18") throw new Error("HUB_SHIPPING_PLUGIN_VERSION is not 1.8.18");
  const php = buildCcpatioHubShippingPhp();
  assertContract(php);

  const zip = buildCcpatioHubShippingZip();
  const downloads = join(process.env.USERPROFILE || process.env.HOME || "", "Downloads");
  mkdirSync(downloads, { recursive: true });
  const outPath = join(downloads, `ccpatio-hub-shipping-v${HUB_SHIPPING_PLUGIN_VERSION}.zip`);
  writeFileSync(outPath, zip);

  const reportDir = join(process.cwd(), "reports", "hub-shipping-v1818");
  mkdirSync(reportDir, { recursive: true });
  const reportZip = join(reportDir, `ccpatio-hub-shipping-v${HUB_SHIPPING_PLUGIN_VERSION}.zip`);
  writeFileSync(reportZip, zip);

  const entries = listZipEntries(zip);
  const backslash = entries.filter((e) => e.includes("\\"));
  const bareRoot = entries.filter((e) => !e.startsWith("ccpatio-hub-shipping/"));
  const junk = entries.filter((e) => /\.(tmp|bak|DS_Store)$/i.test(e) || e.includes(".DS_Store") || e.includes("_tmp"));
  const sha = createHash("sha256").update(zip).digest("hex");
  const preserved = {
    v1817: existsSync(join(downloads, "ccpatio-hub-shipping-v1.8.17.zip")),
    v1816: existsSync(join(downloads, "ccpatio-hub-shipping-v1.8.16.zip")),
  };
  const report = {
    path: outPath,
    reportZip,
    bytes: zip.length,
    sha256: sha,
    version: HUB_SHIPPING_PLUGIN_VERSION,
    build: HUB_SHIPPING_PLUGIN_BUILD,
    assetVer: HUB_SHIPPING_ASSET_VER,
    entryCount: entries.length,
    entries,
    backslashCount: backslash.length,
    bareRootCount: bareRoot.length,
    junkCount: junk.length,
    rollbackZipsPresentInDownloads: preserved,
  };
  writeFileSync(join(reportDir, "v1818-zip-audit.json"), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
  if (entries.length !== 6 || backslash.length || bareRoot.length || junk.length) process.exit(1);
  console.log("ZIP_OK", outPath, sha);
}

main();

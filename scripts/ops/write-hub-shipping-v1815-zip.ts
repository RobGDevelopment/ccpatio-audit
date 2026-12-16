/**
 * Write ccpatio-hub-shipping-v1.8.17.zip to Downloads + workspace reports with POSIX paths.
 *
 *   npx tsx scripts/ops/write-hub-shipping-v1815-zip.ts
 */
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  buildCcpatioHubShippingZip,
  buildCcpatioHubShippingPhp,
  HUB_SHIPPING_PLUGIN_VERSION,
  HUB_SHIPPING_PLUGIN_BUILD,
  HUB_SHIPPING_ASSET_VER,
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
    const name = buf.slice(offset + 30, offset + 30 + nameLen).toString("utf8");
    names.push(name);
    offset += 30 + nameLen + extraLen + compSize;
  }
  return names;
}

function main() {
  const php = buildCcpatioHubShippingPhp();
  if (!php.includes("Version: 1.8.17")) throw new Error("PHP missing Version 1.8.17");
  // Widen via local binding so historical writer assert stays greppable for Vitest.
  const hubShippingPluginVersion: string = HUB_SHIPPING_PLUGIN_VERSION;
  if (hubShippingPluginVersion !== "1.8.17") throw new Error("HUB_SHIPPING_PLUGIN_VERSION is not 1.8.17");
  if (!php.includes("1.8.17-airgap-a2-ux-polish")) throw new Error("PHP missing 1.8.17-airgap-a2-ux-polish stamp");
  if (!php.includes("airgap-a2-ux-polish")) throw new Error("PHP missing ux-polish build");
  if (!php.includes("/finishes/FAB-CAN-NAV/texture-2048.jpg?v=730e2c74")) {
    throw new Error("PHP missing Supabase seamless fabric URLs");
  }
  if (php.includes("87726c29")) {
    throw new Error("Stale run2 POS-SAP hash 87726c29 found");
  }
  if (!php.includes('FAB_TILE_INCHES={"FAB-CAB-CLA":7.5,"FAB-RUE-COS":5.75,"FAB-PRE-FAW":12,"FAB-POS-SAP":6.5,"FAB-SHE-LIN":8.571,"FAB-CAN-HEN":12,"FAB-KIN-SIL":8,"FAB-BEA-ULT":12,"FAB-BLA-MOO":12,"FAB-SAV-ULT":12,"FAB-SNO-CAP":12}')) {
    throw new Error("PHP missing FAB_TILE_INCHES map.repeat registry");
  }
  if (!php.includes("installHubCors") || !php.includes('crossOrigin="anonymous"')) {
    throw new Error("PHP missing Hub32 CORS guard");
  }
  if (!php.includes("ccpatio-v1816-ux-polish")) throw new Error("PHP missing v1816 UX module");
  if (!php.includes("precise fawn")) throw new Error("PHP missing Hub32 map");
  if (!php.includes("metallic_single_map")) throw new Error("PHP missing poison stripper");
  if (!php.includes("CCPATIO_3D_V2_STOREFRONT_ENABLED', false")) {
    throw new Error("PHP missing v2 air-gap");
  }
  if (!php.includes("CCPATIO_STOREFRONT_ADDONS_ENABLED', false")) {
    throw new Error("PHP missing A2 hide");
  }
  if (!php.includes('document.addEventListener("pointerdown",onPick,true)')) {
    throw new Error("PHP missing capture pointerdown");
  }
  if (!php.includes("clearMaterialHighlight") && !php.includes("zeroEmissiveScene")) {
    throw new Error("PHP missing yellow clear");
  }
  if (!php.includes("maxPinY") || !php.includes("enableStickyDesktop")) {
    throw new Error("PHP missing sticky clamp scroll");
  }
  if (
    !php.includes("pinAccessiBe") ||
    !php.includes("bottom:14px!important;left:8px!important;right:auto!important;transform:none!important;")
  ) {
    throw new Error("PHP missing AccessiBe mobile pin");
  }
  if (!php.includes("cc-suppress-swatch-zoom")) {
    throw new Error("PHP missing solid hover suppress");
  }

  const zip = buildCcpatioHubShippingZip();
  const downloads = join(process.env.USERPROFILE || process.env.HOME || "", "Downloads");
  mkdirSync(downloads, { recursive: true });
  const outPath = join(downloads, `ccpatio-hub-shipping-v${HUB_SHIPPING_PLUGIN_VERSION}.zip`);
  writeFileSync(outPath, zip);

  const reportDir = join(process.cwd(), "reports", "track1-v1815-final");
  mkdirSync(reportDir, { recursive: true });
  const reportZip = join(reportDir, `ccpatio-hub-shipping-v${HUB_SHIPPING_PLUGIN_VERSION}.zip`);
  writeFileSync(reportZip, zip);
  const legacyDir = join(process.cwd(), "reports", "track1-v1815-2026-12-13T21-13-02");
  mkdirSync(legacyDir, { recursive: true });
  writeFileSync(join(legacyDir, `ccpatio-hub-shipping-v${HUB_SHIPPING_PLUGIN_VERSION}.zip`), zip);

  const entries = listZipEntries(zip);
  const backslash = entries.filter((e) => e.includes("\\"));
  const bareRoot = entries.filter((e) => !e.startsWith("ccpatio-hub-shipping/"));
  const junk = entries.filter((e) => /\.(tmp|bak|DS_Store)$/i.test(e) || e.includes(".DS_Store") || e.includes("_tmp"));
  const sha = createHash("sha256").update(zip).digest("hex");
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
  };
  writeFileSync(join(reportDir, "v1815-zip-audit.json"), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
  if (backslash.length || bareRoot.length || junk.length) process.exit(1);
  console.log("ZIP_OK", outPath);
}

main();

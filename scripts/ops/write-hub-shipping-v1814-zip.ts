/**
 * Write ccpatio-hub-shipping-v1.8.14.zip to Downloads with POSIX paths.
 *
 *   npx tsx scripts/ops/write-hub-shipping-v1814-zip.ts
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
  if (!php.includes("Version: 1.8.14")) throw new Error("PHP missing Version 1.8.14");
  if (!php.includes("airgap-a2-hub32-w3d")) throw new Error("PHP missing hub32 build");
  if (!php.includes("precise fawn")) throw new Error("PHP missing Hub32 map");
  if (!php.includes("metallic_single_map")) throw new Error("PHP missing poison stripper");
  if (!php.includes('document.addEventListener("pointerdown",onPick,true)')) {
    throw new Error("PHP missing capture pointerdown");
  }

  const zip = buildCcpatioHubShippingZip();
  const downloads = join(process.env.USERPROFILE || process.env.HOME || "", "Downloads");
  mkdirSync(downloads, { recursive: true });
  const outPath = join(downloads, `ccpatio-hub-shipping-v${HUB_SHIPPING_PLUGIN_VERSION}.zip`);
  writeFileSync(outPath, zip);
  const entries = listZipEntries(zip);
  const backslash = entries.filter((e) => e.includes("\\"));
  const bareRoot = entries.filter((e) => !e.startsWith("ccpatio-hub-shipping/"));
  const junk = entries.filter((e) => /\.(tmp|bak|DS_Store)$/i.test(e) || e.includes(".DS_Store"));
  const sha = createHash("sha256").update(zip).digest("hex");
  const report = {
    path: outPath,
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
  console.log(JSON.stringify(report, null, 2));
  if (backslash.length || bareRoot.length || junk.length) process.exit(1);
  console.log("ZIP_OK", outPath);
}

main();

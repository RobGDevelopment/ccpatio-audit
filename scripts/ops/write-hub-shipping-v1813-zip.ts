/**
 * Write ccpatio-hub-shipping-v1.8.13.zip to Downloads with POSIX paths.
 *
 *   npx tsx scripts/ops/write-hub-shipping-v1813-zip.ts
 */
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  buildCcpatioHubShippingZip,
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
  const zip = buildCcpatioHubShippingZip();
  const downloads = join(
    process.env.USERPROFILE || process.env.HOME || "",
    "Downloads",
  );
  mkdirSync(downloads, { recursive: true });
  const outPath = join(downloads, `ccpatio-hub-shipping-v${HUB_SHIPPING_PLUGIN_VERSION}.zip`);
  writeFileSync(outPath, zip);
  const entries = listZipEntries(zip);
  const backslash = entries.filter((e) => e.includes("\\"));
  const bareRoot = entries.filter((e) => !e.startsWith("ccpatio-hub-shipping/"));
  const sha = createHash("sha256").update(zip).digest("hex");
  console.log(
    JSON.stringify(
      {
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
      },
      null,
      2,
    ),
  );
  if (backslash.length || bareRoot.length) {
    process.exit(1);
  }
}

main();

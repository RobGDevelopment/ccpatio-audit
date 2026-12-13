/**
 * Write ccpatio-hub-shipping-v1.8.12.zip to Downloads (POSIX entries).
 * Usage: npx tsx scripts/ops/_tmp-pr48-write-shipping-zip.ts
 */
import { createHash } from "node:crypto";
import { writeFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";
import {
  HUB_SHIPPING_ASSET_VER,
  HUB_SHIPPING_PLUGIN_VERSION,
  buildCcpatioHubShippingZip,
  CCPATIO_HUB_SHIPPING_PHP,
} from "../../src/server/shipping/woo-shipping-plugin-zip";

const out = join(homedir(), "Downloads", "ccpatio-hub-shipping-v1.8.12.zip");
const zip = buildCcpatioHubShippingZip();

// Sanity: POSIX paths + cache-buster present in PHP payload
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
if (!names.every((n) => n.includes("/") && !n.includes("\\"))) {
  throw new Error("ZIP contains non-POSIX paths");
}
if (!CCPATIO_HUB_SHIPPING_PHP.includes(HUB_SHIPPING_ASSET_VER)) {
  throw new Error(`PHP missing asset ver ${HUB_SHIPPING_ASSET_VER}`);
}

writeFileSync(out, zip);
const st = statSync(out);
const sha256 = createHash("sha256").update(zip).digest("hex");
console.log(
  JSON.stringify(
    {
      out,
      bytes: st.size,
      lastWriteTime: st.mtime.toISOString(),
      sha256,
      version: HUB_SHIPPING_PLUGIN_VERSION,
      assetVer: HUB_SHIPPING_ASSET_VER,
      entries: names,
      hasAssetVer: CCPATIO_HUB_SHIPPING_PHP.includes("1.8.12-fe85cb9"),
      hasV2MobileToggle: CCPATIO_HUB_SHIPPING_PHP.includes("isV2Engine"),
    },
    null,
    2,
  ),
);

/**
 * Build candidate zip archive for ccpatio-hub-shipping v1.8.19-rc2 ONLY inside
 * reports/hub-shipping-v1819/ (never touching Downloads or live WordPress).
 *
 * Asserts: 6 entries, LF-only PHP, 4 asset entries byte-identical to Downloads
 * v1.8.18, rc1 ZIP + Downloads v1.8.18 ZIP hashes unchanged, zero v1.8.19 files
 * in Downloads.
 *
 *   npx tsx scripts/ops/write-hub-shipping-v1819-zip.ts
 */
import { createHash } from "node:crypto";
import { execSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { inflateRawSync } from "node:zlib";
import {
  buildCcpatioHubShippingPhp,
  buildCcpatioHubShippingZip,
  HUB_SHIPPING_ASSET_VER,
  HUB_SHIPPING_PLUGIN_BUILD,
  HUB_SHIPPING_PLUGIN_VERSION,
} from "../../src/server/shipping/woo-shipping-plugin-zip";

const OUT_DIR = path.resolve(process.cwd(), "reports/hub-shipping-v1819");
const OUT_ZIP = path.join(OUT_DIR, "ccpatio-hub-shipping-v1.8.19-rc2.zip");
const OUT_MANIFEST = path.join(OUT_DIR, "v1819-rc2-zip-manifest.json");
const RC1_ZIP = path.join(OUT_DIR, "ccpatio-hub-shipping-v1.8.19-rc1.zip");
const RC1_ZIP_SHA256 = "73379adc6d9190300afb226308b95b2b26edecf7a5ec0f5e94b56bb449f820a1";
const DOWNLOADS_DIR = path.join(homedir(), "Downloads");
const DOWNLOADS_V1818 = path.join(DOWNLOADS_DIR, "ccpatio-hub-shipping-v1.8.18.zip");
const EXPECTED_V1818_SHA256 =
  "f5482680c75ac027c9255e43fa2f86fda63efd62e9998516061301d98d67baca";

const ASSET_ENTRY_RE =
  /^ccpatio-hub-shipping\/assets\/(js\/ccpatio-(viewer-3d|3d-bridge)\.v1\.8\.12\.js|basis\/basis_transcoder\.(js|wasm))$/;

type ZipEntry = { name: string; compSize: number; method: number; data: Buffer; sha256: string; bytes: number };

function sha256(buf: Buffer | string): string {
  return createHash("sha256").update(buf).digest("hex");
}

function readZipEntries(buf: Buffer): ZipEntry[] {
  const out: ZipEntry[] = [];
  let offset = 0;
  while (offset + 30 < buf.length) {
    if (buf.readUInt32LE(offset) !== 0x04034b50) break;
    const method = buf.readUInt16LE(offset + 8);
    const compSize = buf.readUInt32LE(offset + 18);
    const nameLen = buf.readUInt16LE(offset + 26);
    const extraLen = buf.readUInt16LE(offset + 28);
    const name = buf.subarray(offset + 30, offset + 30 + nameLen).toString("utf8");
    const start = offset + 30 + nameLen + extraLen;
    const compressed = buf.subarray(start, start + compSize);
    const data = method === 0 ? Buffer.from(compressed) : inflateRawSync(compressed);
    out.push({ name, compSize, method, data, sha256: sha256(data), bytes: data.length });
    offset = start + compSize;
  }
  return out;
}

function gitHead(): string {
  try {
    return execSync("git rev-parse HEAD", { encoding: "utf8" }).trim();
  } catch {
    return "(unavailable)";
  }
}

function main() {
  if (HUB_SHIPPING_PLUGIN_VERSION !== "1.8.19") {
    throw new Error(`Expected version 1.8.19, got ${HUB_SHIPPING_PLUGIN_VERSION}`);
  }

  const php = buildCcpatioHubShippingPhp();
  const crlfCount = (php.match(/\r\n/g) ?? []).length;
  const crCount = (php.match(/\r/g) ?? []).length;
  if (crlfCount > 0 || crCount > 0) {
    throw new Error(`Expected LF-only PHP, found ${crlfCount} CRLF / ${crCount} CR`);
  }

  const requiredStrings = [
    "Version: 1.8.19",
    `content="1.8.19-${HUB_SHIPPING_PLUGIN_BUILD}"`,
    "define( 'CCPATIO_LEGACY_MOBILE_3D_BRIDGE_ENABLED', false );",
    "define( 'CCPATIO_3D_V2_STOREFRONT_ENABLED', false );",
    "define( 'CCPATIO_STOREFRONT_ADDONS_ENABLED', true );",
    "window.__ccpatioCamClampV1819=1;",
    "window.__ccpatioPillowCtrlV1819=1;",
    "function schedulePillowApply(",
    "function isPvW3dPdp()",
    "var CC_W3D_META_ON=",
    "function ccpatio_hub_product_has_base_dekton_choice(",
    'function dedupeDesktopGalleries(){if(isPvW3dPdp())return;',
    'function mobileScrollTrap(){if(isPvW3dPdp())return;',
  ];
  for (const needle of requiredStrings) {
    if (!php.includes(needle)) {
      throw new Error(`Contract check failed: missing ${needle}`);
    }
  }

  // Sacred baselines MUST be intact BEFORE we write anything.
  if (!existsSync(RC1_ZIP)) {
    throw new Error(`Missing sacred rc1 ZIP: ${RC1_ZIP}`);
  }
  const rc1ShaBefore = sha256(readFileSync(RC1_ZIP));
  if (rc1ShaBefore !== RC1_ZIP_SHA256) {
    throw new Error(`rc1 ZIP altered before build! Got ${rc1ShaBefore}`);
  }
  if (!existsSync(DOWNLOADS_V1818)) {
    throw new Error(`Missing Downloads v1.8.18 ZIP: ${DOWNLOADS_V1818}`);
  }
  const downloadsSha = sha256(readFileSync(DOWNLOADS_V1818));
  if (downloadsSha !== EXPECTED_V1818_SHA256) {
    throw new Error(`Downloads v1.8.18 ZIP altered! Got ${downloadsSha}`);
  }
  const downloadsV1819 = readdirSync(DOWNLOADS_DIR).filter((f) => /1\.8\.19/.test(f));
  if (downloadsV1819.length > 0) {
    throw new Error(`Downloads already holds v1.8.19 files: ${downloadsV1819.join(", ")}`);
  }

  const v1818Entries = readZipEntries(readFileSync(DOWNLOADS_V1818));
  const v1818Assets = new Map(
    v1818Entries.filter((e) => ASSET_ENTRY_RE.test(e.name)).map((e) => [e.name, e.sha256]),
  );
  if (v1818Assets.size !== 4) {
    throw new Error(`Expected 4 asset entries in v1.8.18 ZIP, got ${v1818Assets.size}`);
  }

  const zip = buildCcpatioHubShippingZip();
  const entries = readZipEntries(zip);
  if (entries.length !== 6) {
    throw new Error(`Expected 6 ZIP entries, got ${entries.length}: ${entries.map((e) => e.name).join(", ")}`);
  }
  for (const e of entries) {
    if (e.name.includes("\\")) {
      throw new Error(`Non-POSIX backslash in ZIP entry: ${e.name}`);
    }
  }

  const phpEntry = entries.find((e) => /(^|\/)ccpatio-hub-shipping\.php$/.test(e.name));
  if (!phpEntry) throw new Error("ZIP missing ccpatio-hub-shipping.php");
  const sourceSha = sha256(Buffer.from(php, "utf8"));
  if (phpEntry.sha256 !== sourceSha) {
    throw new Error(`ZIP PHP sha ${phpEntry.sha256} !== source sha ${sourceSha}`);
  }
  if (phpEntry.data.includes("\r")) {
    throw new Error("ZIP PHP entry contains CR bytes");
  }

  const assetMismatches: Array<{ name: string; rc2: string; v1818: string }> = [];
  for (const e of entries) {
    if (!ASSET_ENTRY_RE.test(e.name)) continue;
    const expected = v1818Assets.get(e.name);
    if (!expected) {
      assetMismatches.push({ name: e.name, rc2: e.sha256, v1818: "(missing in v1.8.18)" });
    } else if (expected !== e.sha256) {
      assetMismatches.push({ name: e.name, rc2: e.sha256, v1818: expected });
    }
  }
  if (assetMismatches.length) {
    throw new Error(`Asset entries not byte-identical to v1.8.18: ${JSON.stringify(assetMismatches)}`);
  }
  if ([...v1818Assets.keys()].filter((n) => entries.some((e) => e.name === n)).length !== 4) {
    throw new Error("rc2 ZIP is missing one or more of the 4 v1.8.18 asset entries");
  }

  mkdirSync(OUT_DIR, { recursive: true });
  writeFileSync(OUT_ZIP, zip);

  // Re-verify sacred baselines AFTER the write (we never touch them; this catches accidents).
  const rc1ShaAfter = sha256(readFileSync(RC1_ZIP));
  if (rc1ShaAfter !== RC1_ZIP_SHA256) {
    throw new Error(`rc1 ZIP altered after build! Got ${rc1ShaAfter}`);
  }
  const downloadsShaAfter = sha256(readFileSync(DOWNLOADS_V1818));
  if (downloadsShaAfter !== EXPECTED_V1818_SHA256) {
    throw new Error(`Downloads v1.8.18 ZIP altered after build! Got ${downloadsShaAfter}`);
  }
  const downloadsV1819After = readdirSync(DOWNLOADS_DIR).filter((f) => /1\.8\.19/.test(f));
  if (downloadsV1819After.length > 0) {
    throw new Error(`Downloads gained v1.8.19 files: ${downloadsV1819After.join(", ")}`);
  }

  const zipSha = sha256(zip);
  const head = gitHead();
  const manifest = {
    label: "v1.8.19-rc2",
    version: HUB_SHIPPING_PLUGIN_VERSION,
    build: HUB_SHIPPING_PLUGIN_BUILD,
    assetVer: HUB_SHIPPING_ASSET_VER,
    gitHead: head,
    zipPath: OUT_ZIP.replace(/\\/g, "/"),
    zipBytes: zip.byteLength,
    zipSha256: zipSha,
    sourcePhpSha256: sourceSha,
    phpBytes: Buffer.byteLength(php, "utf8"),
    crlfCount,
    crCount,
    entries: entries.map((e) => ({
      name: e.name,
      bytes: e.bytes,
      sha256: e.sha256,
      assetIdenticalToV1818: ASSET_ENTRY_RE.test(e.name) ? true : undefined,
    })),
    sacred: {
      rc1ZipSha256: rc1ShaAfter,
      rc1ZipIntact: rc1ShaAfter === RC1_ZIP_SHA256,
      downloadsV1818Sha256: downloadsShaAfter,
      downloadsV1818Intact: downloadsShaAfter === EXPECTED_V1818_SHA256,
      downloadsV1819Files: downloadsV1819After,
    },
    builtAt: new Date().toISOString(),
  };
  writeFileSync(OUT_MANIFEST, JSON.stringify(manifest, null, 2), "utf8");
  console.log(`[v1.8.19-rc2] Built ${OUT_ZIP} (${zip.byteLength} B, sha256=${zipSha})`);
  console.log(`[v1.8.19-rc2] sourcePhpSha256=${sourceSha} gitHead=${head}`);
  console.log(
    `[v1.8.19-rc2] sacred intact: rc1=${manifest.sacred.rc1ZipIntact} downloadsV1818=${manifest.sacred.downloadsV1818Intact} downloadsV1819Count=${downloadsV1819After.length}`,
  );
}

main();

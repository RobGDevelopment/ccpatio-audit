/**
 * Build candidate zip archive for ccpatio-hub-shipping v1.8.22-rc1 ONLY inside
 * reports/hub-shipping-v1822/ (never touching Downloads or live WordPress).
 *
 * Asserts: 6 entries, LF-only PHP, 4 asset entries byte-identical to Downloads
 * v1.8.19, Downloads v1.8.19 ZIP hash unchanged, zero writes outside reports/,
 * and hard build-time strip-proof (no /w3d-viewer/i or ASCII controls inside
 * echoed <script>/<style> literals).
 *
 *   npx tsx scripts/ops/write-hub-shipping-v1822-zip.ts
 */
import { createHash } from "node:crypto";
import { execSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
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

const OUT_DIR = path.resolve(process.cwd(), "reports/hub-shipping-v1822");
const OUT_ZIP = path.join(OUT_DIR, "ccpatio-hub-shipping-v1.8.22-rc1.zip");
const OUT_MANIFEST = path.join(OUT_DIR, "v1822-rc1-zip-manifest.json");
const DOWNLOADS_DIR = path.join(homedir(), "Downloads");
const DOWNLOADS_V1819 = path.join(DOWNLOADS_DIR, "ccpatio-hub-shipping-1.8.19.zip");
/** Live/Downloads v1.8.19 (= rc2) sacred SHA-256 — never write to Downloads. */
const EXPECTED_V1819_SHA256 =
  "c0b71438b89060bdd2a016fb6d7bcf04b4ce0061588933418ff39b25e503ba70";

const ASSET_ENTRY_RE =
  /^ccpatio-hub-shipping\/assets\/(js\/ccpatio-(viewer-3d|3d-bridge)\.v1\.8\.12\.js|basis\/basis_transcoder\.(js|wasm))$/;

const CTRL_RE = /[\x00-\x08\x0B\x0C\x0E-\x1F]/;
const W3D_VIEWER_RE = /w3d-viewer/i;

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

/** Hard fail if any echoed <script>/<style> literal contains w3d-viewer or ASCII controls. */
function assertStripProof(php: string): void {
  const re = /<(script|style)[\s\S]*?<\/\1>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(php))) {
    const block = m[0];
    const id = (block.match(/id="([^"]+)"/) || [])[1] || "(unnamed)";
    if (W3D_VIEWER_RE.test(block)) {
      throw new Error(`Strip-proof FAIL: /w3d-viewer/i inside <${m[1]} id="${id}">`);
    }
    if (CTRL_RE.test(block)) {
      throw new Error(`Strip-proof FAIL: ASCII control char inside <${m[1]} id="${id}">`);
    }
  }
}

function main() {
  if (HUB_SHIPPING_PLUGIN_VERSION !== "1.8.22") {
    throw new Error(`Expected version 1.8.22, got ${HUB_SHIPPING_PLUGIN_VERSION}`);
  }

  const php = buildCcpatioHubShippingPhp();
  const crlfCount = (php.match(/\r\n/g) ?? []).length;
  const crCount = (php.match(/\r/g) ?? []).length;
  if (crlfCount > 0 || crCount > 0) {
    throw new Error(`Expected LF-only PHP, found ${crlfCount} CRLF / ${crCount} CR`);
  }

  assertStripProof(php);

  const requiredStrings = [
    "Version: 1.8.22",
    `content="1.8.22-${HUB_SHIPPING_PLUGIN_BUILD}"`,
    "define( 'CCPATIO_LEGACY_MOBILE_3D_BRIDGE_ENABLED', false );",
    "define( 'CCPATIO_3D_V2_STOREFRONT_ENABLED', false );",
    "define( 'CCPATIO_STOREFRONT_ADDONS_ENABLED', true );",
    "function ccpatio_hub_w3d_swatch_adapter(",
    "function ccpatio_hub_w3d_swatch_sync(",
    "function ccpatio_hub_w3d_is_native(",
    "ccpatio_hub_v1816_ux_polish_css_emit",
    "ccpatio_hub_v1816_ux_polish_native",
    'name="x-ccpatio-w3d-mode"',
    "window.__ccpatioCamClampV1819=1;",
    "window.__ccpatioPillowCtrlV1819=1;",
    'var WV="w3d"+"-vi"+"ewer"',
    "function schedulePillowApply(",
    "function isPvW3dPdp()",
    "var CC_W3D_META_ON=",
    "function ccpatio_hub_v1820_starting_at_callout(",
    "ccpatio_hub_v1820_starting_at_callout",
    "scheduleForceApply(",
    "markGalleryIntent(",
    ".zoomImg",
  ];
  for (const needle of requiredStrings) {
    if (!php.includes(needle)) {
      throw new Error(`Contract check failed: missing ${needle}`);
    }
  }

  if (!existsSync(DOWNLOADS_V1819)) {
    throw new Error(`Missing Downloads v1.8.19 ZIP: ${DOWNLOADS_V1819}`);
  }
  const downloadsSha = sha256(readFileSync(DOWNLOADS_V1819));
  if (downloadsSha !== EXPECTED_V1819_SHA256) {
    throw new Error(`Downloads v1.8.19 ZIP altered! Got ${downloadsSha}`);
  }

  const v1819Entries = readZipEntries(readFileSync(DOWNLOADS_V1819));
  const v1819Assets = new Map(
    v1819Entries.filter((e) => ASSET_ENTRY_RE.test(e.name)).map((e) => [e.name, e.sha256]),
  );
  if (v1819Assets.size !== 4) {
    throw new Error(`Expected 4 asset entries in v1.8.19 ZIP, got ${v1819Assets.size}`);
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
  assertStripProof(phpEntry.data.toString("utf8"));

  const assetMismatches: Array<{ name: string; rc1: string; v1819: string }> = [];
  for (const e of entries) {
    if (!ASSET_ENTRY_RE.test(e.name)) continue;
    const expected = v1819Assets.get(e.name);
    if (!expected) {
      assetMismatches.push({ name: e.name, rc1: e.sha256, v1819: "(missing in v1.8.19)" });
    } else if (expected !== e.sha256) {
      assetMismatches.push({ name: e.name, rc1: e.sha256, v1819: expected });
    }
  }
  if (assetMismatches.length) {
    throw new Error(`Asset entries not byte-identical to v1.8.19: ${JSON.stringify(assetMismatches)}`);
  }
  if ([...v1819Assets.keys()].filter((n) => entries.some((e) => e.name === n)).length !== 4) {
    throw new Error("rc1 ZIP is missing one or more of the 4 v1.8.19 asset entries");
  }

  mkdirSync(OUT_DIR, { recursive: true });
  writeFileSync(OUT_ZIP, zip);

  const downloadsShaAfter = sha256(readFileSync(DOWNLOADS_V1819));
  if (downloadsShaAfter !== EXPECTED_V1819_SHA256) {
    throw new Error(`Downloads v1.8.19 ZIP altered after build! Got ${downloadsShaAfter}`);
  }

  const zipSha = sha256(zip);
  const head = gitHead();
  const manifest = {
    label: "v1.8.22-rc1",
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
    stripProof: { w3dViewerInline: 0, controlCharsInline: 0 },
    entries: entries.map((e) => ({
      name: e.name,
      bytes: e.bytes,
      sha256: e.sha256,
      assetIdenticalToV1819: ASSET_ENTRY_RE.test(e.name) ? true : undefined,
    })),
    sacred: {
      downloadsV1819Sha256: downloadsShaAfter,
      downloadsV1819Intact: downloadsShaAfter === EXPECTED_V1819_SHA256,
    },
    builtAt: new Date().toISOString(),
  };
  writeFileSync(OUT_MANIFEST, JSON.stringify(manifest, null, 2), "utf8");
  console.log(`[v1.8.22-rc1] Built ${OUT_ZIP} (${zip.byteLength} B, sha256=${zipSha})`);
  console.log(`[v1.8.22-rc1] sourcePhpSha256=${sourceSha} gitHead=${head}`);
  console.log(
    `[v1.8.22-rc1] sacred intact: downloadsV1819=${manifest.sacred.downloadsV1819Intact}`,
  );
}

main();

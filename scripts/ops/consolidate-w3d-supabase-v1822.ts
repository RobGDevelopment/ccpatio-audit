/**
 * v1.8.22 — Sweep 1: rebuild Sunbrella Cabana Classic (FAB-CAB-CLA) as a true 2D woven
 * texture (25% Jet Black | 50% White | 25% Jet Black) at registry scale 6.81.
 *
 * EVERY other swatch (6 powder coats, 6 Dekton stones, 19 other Sunbrella/Ultraleather
 * fabrics) is pass-through of its current live Supabase URL: exact bytes, no processing,
 * no upload, no registry rewrite. The 4 geometric Sunbrellas (Posh Sapphire, Precise Fawn,
 * Rue Coastal, Shelter Linen) are additionally pinned to exact URL + scale + byte sha8.
 *
 * Default mode is --dry-run: local preview JPEGs + metrics JSON under reports/ only.
 * Zero Supabase / WordPress / DB network writes and zero source-file edits unless --execute.
 *
 * Does NOT read .env* in dry-run (public GETs for source textures only).
 *
 *   npx tsx scripts/ops/consolidate-w3d-supabase-v1822.ts
 *   npx tsx scripts/ops/consolidate-w3d-supabase-v1822.ts --dry-run
 *   npx dotenv -e .env.local -- tsx scripts/ops/consolidate-w3d-supabase-v1822.ts --execute
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  assertCabanaLayoutGates,
  assertWeaveJoinGates,
  decodeRgb,
  macroRowBandVarPct,
  measureRgbStats,
  renderNxNTiledContactSheet,
  renderWrapCrop,
  synthesizeCabanaClassic,
  type CabanaLayoutMetrics,
  type WeaveJoinMetric,
  type RgbStats,
  type StripeMetrics,
} from "./lib/w3d-texture-remediation-v1822";
import {
  W3D_SWATCH_REGISTRY,
  type W3dSwatchRow,
} from "../../src/server/shipping/w3d-swatch-registry-v1821";

const EXECUTE = process.argv.includes("--execute");
const DRY_RUN = !EXECUTE; // default dry-run even without the flag

const SUPA_HOST = "nnvxmrwazvxuojgvzxrz.supabase.co";
const SUPA_BASE = `https://${SUPA_HOST}/storage/v1/object/public/product-images`;
const IMMUTABLE_CACHE = "31536000";
const LEGACY_CACHE = "3600";
const PRODUCT_IMAGES_BUCKET = "product-images";

const OUT_DIR = path.join(
  process.cwd(),
  "reports",
  "hub-shipping-v1822",
  "texture-remediation",
);
const PREVIEW_DIR = path.join(OUT_DIR, "previews");
const METRICS_PATH = path.join(OUT_DIR, "metrics.json");
const MANIFEST_PATH = path.join(OUT_DIR, "manifest-32-skus.json");
const REGISTRY_PATH = path.join(
  process.cwd(),
  "src",
  "server",
  "shipping",
  "w3d-swatch-registry-v1821.ts",
);
const PLUGIN_ZIP_PATH = path.join(
  process.cwd(),
  "src",
  "server",
  "shipping",
  "woo-shipping-plugin-zip.ts",
);

/**
 * Prefer pre-remediation Supabase bytes when the live registry already points at a
 * failed seam-smear tile (Cabana Classic b8795347 / c0eb73dd family).
 */
const FAB_SOURCE_OVERRIDES: Readonly<Record<string, string>> = {
  "FAB-CAB-CLA":
    "https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/product-images/finishes/FAB-CAB-CLA/texture-2048-703f86b5.jpg",
};

/**
 * Geometric Sunbrellas restored to untouched pass-through (Sweep 1). Exact live URL + scale;
 * fetched bytes must hash to the sha8 in the URL or the run refuses.
 */
const PINNED_PASS_THROUGH: Readonly<Record<string, { url: string; scale: number }>> = {
  "FAB-POS-SAP": {
    url: "https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/product-images/finishes/FAB-POS-SAP/texture-2048-0d441220.jpg",
    scale: 6.5,
  },
  "FAB-PRE-FAW": {
    url: "https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/product-images/finishes/FAB-PRE-FAW/texture-2048-9743e5c9.jpg",
    scale: 23,
  },
  "FAB-RUE-COS": {
    url: "https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/product-images/finishes/FAB-RUE-COS/texture-2048-a9db9b71.jpg",
    scale: 5.75,
  },
  "FAB-SHE-LIN": {
    url: "https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/product-images/finishes/FAB-SHE-LIN/texture-2048-b34dd563.jpg",
    scale: 8.571,
  },
};

/**
 * Registry data-w3d-scale for Cabana Classic, in physical inches per tile — same convention
 * as Rue Coastal 5.75 / Posh Sapphire 6.5 under viewer.js `repeat = 1 / scale`.
 */
const CABANA_REGISTRY_SCALE = 6.81;
/** Hub world-inch tile size (FAB_TILE_INCHES / pillow UV math) — equals the registry scale. */
const CABANA_TILE_INCHES = 6.81;

/** Only Cabana Classic is remediated in Sweep 1. */
const STRIPED_FABRICS = new Set(["FAB-CAB-CLA"]);

type PlannedRow = {
  sku: string;
  label: string;
  group: W3dSwatchRow["group"];
  scale: number | null;
  sourceUrl: string;
  action: "remediate-cabana" | "pass-through";
  textureSha256: string;
  textureSha8: string;
  textureBytes: number;
  objectPath: string;
  legacyPath: string;
  publicUrl: string;
  before: RgbStats | null;
  after: RgbStats | null;
  notes: string[];
  stripe: StripeMetrics | null;
  layout: CabanaLayoutMetrics | null;
  weaveJoins: WeaveJoinMetric[] | null;
  tiled4x4VarPct: number | null;
  tiled4x4MacroBandPct: number | null;
  stripeGateOk: boolean | null;
  /** sha8 in the source URL matches sha256(bytes)[0..8] (pass-through integrity). */
  sourceSha8Match: boolean | null;
};

function sha8FromUrl(url: string): string | null {
  const m = /texture-2048-([0-9a-f]{8})\.jpg$/i.exec(url);
  return m ? m[1]!.toLowerCase() : null;
}

function sha256Of(buf: Buffer): string {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

function textureObjectPath(sku: string, sha256: string): string {
  return `finishes/${sku}/texture-2048-${sha256.slice(0, 8)}.jpg`;
}

function publicUrlFor(objectPath: string): string {
  return `${SUPA_BASE}/${objectPath}`;
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

async function fetchPublicJpeg(url: string): Promise<Buffer> {
  let lastErr = "unknown";
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const res = await fetch(url, {
        cache: "no-store",
        headers: {
          "user-agent": "CCPatio-Hub-v1822-texture-consolidate/1.0",
          accept: "image/jpeg,image/*,*/*",
        },
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return Buffer.from(await res.arrayBuffer());
    } catch (e) {
      lastErr = e instanceof Error ? e.message : String(e);
      await sleep(400 * attempt);
    }
  }
  throw new Error(`fetch ${url}: ${lastErr}`);
}

function statsSummary(s: RgbStats | null) {
  if (!s) return null;
  return {
    avgRgb: s.avgRgb.map((x) => Math.round(x * 10) / 10),
    hsl: {
      h: Math.round(s.hsl.h * 10) / 10,
      s: Math.round(s.hsl.s * 10) / 10,
      l: Math.round(s.hsl.l * 10) / 10,
    },
    edgeMae: {
      lr: Math.round(s.edgeMae.lr * 100) / 100,
      tb: Math.round(s.edgeMae.tb * 100) / 100,
    },
    size: `${s.width}x${s.height}`,
  };
}

async function processSku(
  row: W3dSwatchRow,
  cache: Map<string, Buffer>,
): Promise<{ planned: PlannedRow; jpeg: Buffer }> {
  const notes: string[] = [];
  let sourceUrl = row.url;
  let action: PlannedRow["action"] = "pass-through";
  let jpeg: Buffer;
  let before: RgbStats | null = null;
  let after: RgbStats | null = null;
  let stripe: StripeMetrics | null = null;
  let layout: CabanaLayoutMetrics | null = null;
  let weaveJoins: WeaveJoinMetric[] | null = null;

  const pin = PINNED_PASS_THROUGH[row.sku];
  if (pin) {
    if (row.url !== pin.url || row.scale !== pin.scale) {
      throw new Error(
        `REFUSE: ${row.sku} registry drifted from pinned pass-through ` +
          `(url=${row.url} scale=${row.scale}; want ${pin.url} scale=${pin.scale})`,
      );
    }
  }
  if (row.sku === "FAB-CAB-CLA") {
    action = "remediate-cabana";
    if (FAB_SOURCE_OVERRIDES[row.sku]) sourceUrl = FAB_SOURCE_OVERRIDES[row.sku]!;
  }

  if (!cache.has(sourceUrl)) {
    cache.set(sourceUrl, await fetchPublicJpeg(sourceUrl));
  }
  const source = cache.get(sourceUrl)!;
  const urlSha8 = sha8FromUrl(sourceUrl);
  const sourceSha8Match = urlSha8 ? sha256Of(source).slice(0, 8) === urlSha8 : null;
  if (pin && sourceSha8Match !== true) {
    throw new Error(`REFUSE: ${row.sku} fetched bytes do not hash to ${urlSha8} (${sha256Of(source).slice(0, 8)})`);
  }

  let tiled4x4VarPct: number | null = null;
  let tiled4x4MacroBandPct: number | null = null;
  let stripeGateOk: boolean | null = null;

  if (action === "remediate-cabana") {
    const result = await synthesizeCabanaClassic(source);
    jpeg = result.jpeg;
    before = result.before;
    after = result.after;
    stripe = result.stripe;
    layout = result.layout;
    const r = result.detailRects;
    weaveJoins = result.joinMetrics;
    notes.push(
      `cabana 2D weave synth (lattice-rectified): white detail ${r.white.w}x${r.white.h}@${r.white.x},${r.white.y} ` +
        `(tile ${result.tiles.white.periodX}x${result.tiles.white.periodY}, max shift ${result.tiles.white.maxShiftPx.toFixed(1)}px) ` +
        `black detail ${r.black.w}x${r.black.h}@${r.black.x},${r.black.y} ` +
        `(tile ${result.tiles.black.periodX}x${result.tiles.black.periodY}, max shift ${result.tiles.black.maxShiftPx.toFixed(1)}px)`,
    );
    notes.push(
      `internal joins: ` +
        weaveJoins.map((j) => `${j.label}@${j.axis}=${j.pos} phase-err ${j.phaseErrCycles.map((v) => v.toFixed(3)).join("/")}cyc`).join(" "),
    );
    notes.push(
      `duty=${layout.dutyBlackPct.toFixed(2)}% black=${layout.blackMeanRgb.map((x) => x.toFixed(1)).join("/")} ` +
        `white=${layout.whiteMeanRgb.map((x) => x.toFixed(1)).join("/")} ` +
        `flat colB/colW/rowW=${layout.blackColumnFlatPct.toFixed(2)}/${layout.whiteColumnFlatPct.toFixed(2)}/${layout.whiteRowFlatPct.toFixed(2)}% ` +
        `macroBand=${layout.macroRowBandPct.toFixed(3)}% wrap lr/tb=${layout.wrapLrRatio.toFixed(2)}/${layout.wrapTbRatio.toFixed(2)} ` +
        `weave2d=${layout.weave2dRatio.toFixed(2)} identRows=${(layout.identicalRowFrac * 100).toFixed(2)}% ` +
        `registryScale→${CABANA_REGISTRY_SCALE}`,
    );

    fs.mkdirSync(OUT_DIR, { recursive: true });
    const sheet = await renderNxNTiledContactSheet(jpeg, { n: 4, cellSize: 512 });
    const sheetPath = path.join(OUT_DIR, `${row.sku}-4x4-tiled.jpg`);
    fs.writeFileSync(sheetPath, sheet.jpeg);
    // 1:1 crop straddling the x=512 stripe edge and the y=2047→0 vertical wrap seam.
    const cropPath = path.join(OUT_DIR, `${row.sku}-1to1-crop.jpg`);
    fs.writeFileSync(cropPath, await renderWrapCrop(jpeg, 256, 1792, 512));
    // 1:1 crops centred on each internal patch-repeat join (no lines drawn).
    const wx = result.joins.find((j) => j.label === "white-X");
    const bx = result.joins.find((j) => j.label === "black-X");
    const joinCrops: Array<[string, number, number]> = [
      ["white-xjoin", (wx?.pos ?? 1024) + 16 - 256, 1024 - 256],
      ["black-xjoin", (bx?.pos ?? 256) + 16 - 256, 1024 - 256],
      ["yjoin", 512 - 256, 1024 + 16 - 256],
    ];
    for (const [name, x0, y0] of joinCrops) {
      fs.writeFileSync(path.join(OUT_DIR, `${row.sku}-1to1-${name}.jpg`), await renderWrapCrop(jpeg, x0, y0, 512));
    }
    tiled4x4VarPct = sheet.rowLumaVarPct;
    // 8px on the 4x-downsampled sheet ≈ 32px at full res: shadow bands, not weft yarn rows.
    tiled4x4MacroBandPct = macroRowBandVarPct(sheet.rgb, sheet.size, sheet.size, 8);
    const gate = assertCabanaLayoutGates(layout);
    gate.failures.push(...assertWeaveJoinGates(weaveJoins).failures);
    if (tiled4x4MacroBandPct > 0.5) gate.failures.push(`4x4 macro band ${tiled4x4MacroBandPct.toFixed(3)}% > 0.5%`);
    stripeGateOk = gate.failures.length === 0;
    notes.push(
      `4x4 ${sheetPath.replace(/\\/g, "/")} macroBand=${tiled4x4MacroBandPct.toFixed(3)}% ` +
        `(per-row incl. weft ${sheet.rowLumaVarPct.toFixed(3)}%) crop ${cropPath.replace(/\\/g, "/")} ` +
        `gate=${stripeGateOk ? "PASS" : "FAIL"}` +
        (gate.failures.length ? ` [${gate.failures.join("; ")}]` : ""),
    );
  } else {
    // Live Supabase texture — exact bytes, zero processing, sha8 unchanged.
    jpeg = source;
    const dec = await decodeRgb(source);
    before = measureRgbStats(dec.data, dec.w, dec.h);
    after = before;
    notes.push(
      `pass-through (exact bytes${pin ? ", pinned" : ""}; url sha8 ${
        sourceSha8Match === null ? "n/a" : sourceSha8Match ? "matches" : "MISMATCH"
      })`,
    );
  }

  const textureSha256 = sha256Of(jpeg);
  const scale = row.sku === "FAB-CAB-CLA" ? CABANA_REGISTRY_SCALE : row.scale;
  const objectPath = textureObjectPath(row.sku, textureSha256);
  const planned: PlannedRow = {
    sku: row.sku,
    label: row.label,
    group: row.group,
    scale,
    sourceUrl,
    action,
    textureSha256,
    textureSha8: textureSha256.slice(0, 8),
    textureBytes: jpeg.length,
    objectPath,
    legacyPath: `finishes/${row.sku}/texture-2048.jpg`,
    // Pass-through keeps the exact live URL; only the remediated Cabana gets a new address.
    publicUrl: action === "pass-through" ? row.url : publicUrlFor(objectPath),
    before,
    after,
    notes,
    stripe,
    layout,
    weaveJoins,
    tiled4x4VarPct,
    tiled4x4MacroBandPct,
    stripeGateOk,
    sourceSha8Match,
  };
  return { planned, jpeg };
}

async function uploadWithRetry(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  supabase: any,
  objPath: string,
  body: Buffer,
  cacheControl: string,
): Promise<void> {
  let lastErr = "unknown";
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const up = await supabase.storage.from(PRODUCT_IMAGES_BUCKET).upload(objPath, body, {
        contentType: "image/jpeg",
        upsert: true,
        cacheControl,
      });
      if (!up.error) return;
      lastErr = up.error.message;
    } catch (err) {
      lastErr = err instanceof Error ? err.message : String(err);
    }
    await sleep(1500 * attempt);
  }
  throw new Error(`Storage upload ${objPath}: ${lastErr}`);
}

function patchRegistryFile(planned: PlannedRow[]): void {
  let src = fs.readFileSync(REGISTRY_PATH, "utf8");

  // Patch FAB sha8 map ONLY for remediated FABs (Cabana). PWD / DKT const blocks and every
  // pass-through FAB stay byte-identical — Sweep 1 never rewrites them.
  for (const p of planned) {
    if (!p.sku.startsWith("FAB-") || p.action === "pass-through") continue;
    const re = new RegExp(`("${p.sku}":\\s*")([0-9a-f]{8})(")`);
    if (re.test(src)) {
      src = src.replace(re, `$1${p.textureSha8}$3`);
    }
  }

  // Cabana Classic registry scale → physical inches per tile (6.81).
  src = src.replace(
    /\{ label: "Cabana Classic", group: "sunbrella", url: fab\("FAB-CAB-CLA"\), scale: [^,]+, sku: "FAB-CAB-CLA" \}/,
    `{ label: "Cabana Classic", group: "sunbrella", url: fab("FAB-CAB-CLA"), scale: ${CABANA_REGISTRY_SCALE}, sku: "FAB-CAB-CLA" }`,
  );

  fs.writeFileSync(REGISTRY_PATH, src, "utf8");

  // Keep FAB_TILE_INCHES Cabana at physical inches; never overwrite with registry scale.
  if (fs.existsSync(PLUGIN_ZIP_PATH)) {
    let phpSrc = fs.readFileSync(PLUGIN_ZIP_PATH, "utf8");
    phpSrc = phpSrc.replace(
      /"FAB-CAB-CLA":\s*[0-9.]+/,
      `"FAB-CAB-CLA":${CABANA_TILE_INCHES}`,
    );
    // Patch V1818_FAB_ASSET_SHA8 texture column for remidiated FABs.
    for (const p of planned) {
      if (!p.sku.startsWith("FAB-")) continue;
      if (p.action === "pass-through") continue;
      const re = new RegExp(`("${p.sku}":\\s*\\[\\s*")([0-9a-f]{8})(")`);
      phpSrc = phpSrc.replace(re, `$1${p.textureSha8}$3`);
    }
    fs.writeFileSync(PLUGIN_ZIP_PATH, phpSrc, "utf8");
  }
}

async function main(): Promise<number> {
  fs.mkdirSync(PREVIEW_DIR, { recursive: true });
  console.log(`[v1822-consolidate] mode=${DRY_RUN ? "dry-run" : "execute"} out=${OUT_DIR}`);

  const ordered = [...W3D_SWATCH_REGISTRY];
  const cache = new Map<string, Buffer>();
  const planned: PlannedRow[] = [];
  const jpegBySku = new Map<string, Buffer>();

  for (const row of ordered) {
    process.stdout.write(`[plan] ${row.sku.padEnd(18)} ${row.label} … `);
    const { planned: p, jpeg } = await processSku(row, cache);
    planned.push(p);
    jpegBySku.set(p.sku, jpeg);
    const previewPath = path.join(PREVIEW_DIR, `${p.sku}.jpg`);
    fs.writeFileSync(previewPath, jpeg);
    console.log(
      `${p.action} sha8=${p.textureSha8} bytes=${p.textureBytes} ` +
        `L=${p.after?.hsl.l.toFixed(1) ?? "?"} MAE=${p.after ? `${p.after.edgeMae.lr.toFixed(2)}/${p.after.edgeMae.tb.toFixed(2)}` : "-"}`,
    );
    for (const n of p.notes) console.log(`         ${n}`);
  }

  const wpRefs = planned.filter((p) => /ccpatio\.com\/wp-content\/uploads\//i.test(p.publicUrl));
  const bronze = planned.find((p) => p.sku === "PWD-OIL-RUB-BRONZE");
  const cabana = planned.find((p) => p.sku === "FAB-CAB-CLA");

  const striped = planned.filter((p) => STRIPED_FABRICS.has(p.sku));
  const stripeGatesPass = striped.every((p) => p.stripeGateOk === true);

  const metrics = {
    generatedAt: new Date().toISOString(),
    mode: DRY_RUN ? "dry-run" : "execute",
    targets: {
      bronzeL: [18, 21],
      bronzeAvgRgb: { r: [62, 70], g: [45, 52], b: [29, 35] },
      bronzeHue: [28, 32],
      cabanaRegistryScale: CABANA_REGISTRY_SCALE,
      cabanaTileInches: CABANA_TILE_INCHES,
      cabanaDutyBlackPct: [49.5, 50.5],
      cabanaBlackMeanRgb: [34, 36, 38],
      cabanaWhiteMeanRgb: [233, 235, 237],
      cabanaMeanTolerance: 3,
      cabanaBarFlatnessMaxPct: { whiteCol: 1, whiteRow: 1, blackCol: 2.5 },
      cabanaMacroRowBandMaxPct: 0.5,
      cabanaWrapSeamRatioMax: 1.25,
      cabanaWeave2dRatioMin: 0.4,
      cabanaInternalJoinMaxPhaseErrCycles: 0.25,
    },
    gates: {
      bronzeLInRange:
        bronze?.after != null && bronze.after.hsl.l >= 18 && bronze.after.hsl.l <= 21.5,
      bronzeHueWarm:
        bronze?.after != null && bronze.after.hsl.h >= 26 && bronze.after.hsl.h <= 36,
      cabanaDutyOk:
        cabana?.layout != null && Math.abs(cabana.layout.dutyBlackPct - 50) <= 0.5,
      cabanaWrapSeamOk:
        cabana?.layout != null && cabana.layout.wrapLrRatio <= 1.25 && cabana.layout.wrapTbRatio <= 1.25,
      cabanaWeave2dOk: cabana?.layout != null && cabana.layout.weave2dRatio >= 0.4,
      cabanaInternalJoinsOk: cabana?.weaveJoins != null && assertWeaveJoinGates(cabana.weaveJoins).ok,
      stripe4x4GatesOk: stripeGatesPass,
      pinnedPassThroughSha8Ok: planned
        .filter((p) => p.sku in PINNED_PASS_THROUGH)
        .every((p) => p.action === "pass-through" && p.sourceSha8Match === true),
      passThroughCount: planned.filter((p) => p.action === "pass-through").length,
      plannedWpRefsInPublicUrl: wpRefs.length,
      registryWouldHaveWpRefsAfterExecute: 0,
    },
    finishes: planned.map((p) => ({
      sku: p.sku,
      label: p.label,
      group: p.group,
      scale: p.scale,
      action: p.action,
      sourceUrl: p.sourceUrl,
      textureSha8: p.textureSha8,
      textureSha256: p.textureSha256,
      textureBytes: p.textureBytes,
      objectPath: p.objectPath,
      publicUrl: p.publicUrl,
      before: statsSummary(p.before),
      after: statsSummary(p.after),
      stripe: p.stripe,
      layout: p.layout,
      weaveJoins: p.weaveJoins,
      tiled4x4VarPct: p.tiled4x4VarPct,
      tiled4x4MacroBandPct: p.tiled4x4MacroBandPct,
      stripeGateOk: p.stripeGateOk,
      sourceSha8Match: p.sourceSha8Match,
      notes: p.notes,
      preview: path.join("previews", `${p.sku}.jpg`).replace(/\\/g, "/"),
      tiled4x4: STRIPED_FABRICS.has(p.sku) ? `${p.sku}-4x4-tiled.jpg` : null,
      crop1to1: STRIPED_FABRICS.has(p.sku) ? `${p.sku}-1to1-crop.jpg` : null,
    })),
  };
  fs.writeFileSync(METRICS_PATH, JSON.stringify(metrics, null, 2));
  console.log(`\n[v1822-consolidate] wrote ${METRICS_PATH}`);

  const manifest = {
    generatedAt: new Date().toISOString(),
    mode: DRY_RUN ? "dry-run" : "execute",
    supabaseHost: SUPA_HOST,
    bucket: PRODUCT_IMAGES_BUCKET,
    wpContentUploadRefs: 0,
    finishes: planned.map((p) => ({
      sku: p.sku,
      label: p.label,
      group: p.group,
      scale: p.scale,
      url: p.publicUrl,
      textureSha8: p.textureSha8,
      objectPath: p.objectPath,
    })),
  };
  fs.writeFileSync(MANIFEST_PATH, JSON.stringify(manifest, null, 2));
  console.log(`[v1822-consolidate] wrote ${MANIFEST_PATH} (${planned.length} SKUs)`);

  if (DRY_RUN) {
    console.log(
      `\nDry-run complete. ${planned.length} preview JPEGs under ${PREVIEW_DIR}. Zero network writes.`,
    );
    console.log(
      `Bronze (pass-through, live bytes) L=${bronze?.after?.hsl.l.toFixed(1)} sha8=${bronze?.textureSha8} ` +
        `(gate ${metrics.gates.bronzeLInRange ? "PASS" : "CHECK"})`,
    );
    console.log(
      `Cabana: duty=${cabana?.layout?.dutyBlackPct.toFixed(2) ?? "?"}% ` +
        `black=${cabana?.layout?.blackMeanRgb.map((x) => x.toFixed(1)).join("/")} ` +
        `white=${cabana?.layout?.whiteMeanRgb.map((x) => x.toFixed(1)).join("/")} ` +
        `4x4 macroBand=${cabana?.tiled4x4MacroBandPct?.toFixed(3) ?? "?"}% ` +
        `gate=${cabana?.stripeGateOk ? "PASS" : "FAIL"} registryScale→${CABANA_REGISTRY_SCALE}`,
    );
    console.log(
      `Pass-through: ${metrics.gates.passThroughCount}/${planned.length} untouched; pinned 4 sha8 ` +
        `${metrics.gates.pinnedPassThroughSha8Ok ? "OK" : "FAIL"}`,
    );
    // Dry-run never edits source files (registry / plugin) — reports/ only.
    if (!stripeGatesPass || !metrics.gates.cabanaDutyOk || !metrics.gates.pinnedPassThroughSha8Ok) {
      console.error(`[v1822-consolidate] DRY-RUN GATE FAIL — fix remediation before --execute`);
      return 1;
    }
    return 0;
  }

  // ---- execute path (operator-run only) ----
  const { loadEnvConfig } = await import("@next/env");
  loadEnvConfig(process.cwd());
  const { getSupabaseAdmin } = await import("../../src/lib/supabase-storage");
  const supabase = getSupabaseAdmin();

  if (!stripeGatesPass || !metrics.gates.pinnedPassThroughSha8Ok) {
    console.error(`REFUSE --execute: Cabana / pass-through gates failed`);
    return 1;
  }
  for (const p of planned) {
    // Sweep 1 uploads ONLY remediated textures (Cabana). Pass-through rows keep live bytes + URLs.
    if (p.action === "pass-through") continue;
    const body = jpegBySku.get(p.sku)!;
    await uploadWithRetry(supabase, p.objectPath, body, IMMUTABLE_CACHE);
    await uploadWithRetry(supabase, p.legacyPath, body, LEGACY_CACHE);
    console.log(`[up] ${p.sku.padEnd(18)} ${p.objectPath} (+ legacy)`);
  }

  patchRegistryFile(planned);
  console.log(`[v1822-consolidate] patched ${REGISTRY_PATH} + plugin FAB tile/sha8`);

  const wpLeft = planned.filter((p) => /wp-content\/uploads/i.test(p.publicUrl));
  if (wpLeft.length) {
    console.error(`REFUSE: ${wpLeft.length} planned URLs still on wp-content/uploads`);
    return 1;
  }
  console.log(`[v1822-consolidate] EXECUTE OK — 0/32 wp-content/uploads refs in manifest`);
  return 0;
}

main()
  .then((code) => process.exit(code))
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });

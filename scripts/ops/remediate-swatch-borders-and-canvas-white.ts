/**
 * Strike F — WS2 Remediation Script:
 *   1. Audits ALL 32 canonical finishes in `ecommerce_finish_assets` using both
 *      `detectPollutedSwatchFrame` and `detectSwatchEdgeBorderOrSliver`.
 *   2. Eliminates baked-in crop-box frames and edge slivers (specifically `FAB-CAN-BLA`,
 *      `FAB-CAN-NAV`, `FAB-CRU-ASH`, `FAB-HER-PAP`, `FAB-SHE-LIN`, `FAB-DUM-STU`,
 *      `FAB-RIT-NEC`, `FAB-CAB-CLA` right-edge white sliver, plus any other flagged finish)
 *      by cropping clean 100% interior squares directly from raw `HighRezImages/` masters.
 *   3. Replaces `FAB-CAN-WHI` (Canvas White) coarse chunky basketweave with the true
 *      smooth, fine-weave white Sunbrella Canvas White (`5453-0000`, `Fabrics/PV205061.JPG`).
 *   4. Pre-verifies 2048x2048 & 512x512 buffers BEFORE upload, uploads to Supabase Pro Storage
 *      (`cacheControl: "31536000"`), updates BOTH `ecommerce_finish_assets` (canonical + aliases)
 *      AND `finish_intake` (`?v=<sha8>`), writes one `portal_audit_log` row, and re-verifies
 *      32/32 live HTTP 200 with 0 polluted & 0 edge-sliver failures.
 *
 * Default: --dry-run (writes nothing to Storage or DB).
 * Apply:   --apply
 *
 * Usage:
 *   npx dotenv -e .env.local -- tsx scripts/ops/remediate-swatch-borders-and-canvas-white.ts --dry-run
 *   npx dotenv -e .env.local -- tsx scripts/ops/remediate-swatch-borders-and-canvas-white.ts --apply
 */
import { loadEnvConfig } from "@next/env";
loadEnvConfig(process.cwd());

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { eq, inArray, or } from "drizzle-orm";
import sharp from "sharp";
import { closeDb, getDb } from "../../src/server/db/client";
import { ecommerce_finish_assets, finish_intake } from "../../src/server/db/schema";
import { ECOMMERCE_32_FINISHES } from "../../src/server/ecommerce/ecommerce-32-finish-roster";
import { writePortalAuditEntry } from "../../src/server/ecommerce/portal-audit-log";
import { getPublicObjectUrl, getSupabaseAdmin, PRODUCT_IMAGES_BUCKET } from "../../src/lib/supabase-storage";
import {
  DEFAULT_POLLUTION_INSET_FRAC,
  detectPollutedSwatchFrame,
  detectSwatchEdgeBorderOrSliver,
  detectSyntheticThreeBandStripe,
} from "./lib/swatch-pollution-detect";

const APPLY = process.argv.includes("--apply");
const HIGH_REZ_ROOT = "C:\\Workspace\\ccpatio-media-staging\\HighRezImages";
const TEXTURE_PX = 2048;
const THUMB_PX = 512;

type RawCropSpec = {
  /** Relative path under HighRezImages (e.g. `Fabrics/PV205061.JPG`). */
  rawFile: string;
  /** Safe 100% interior fabric crop rectangle in raw image coordinates (8640x5760). */
  crop: { left: number; top: number; width: number; height: number };
  /** Alias SKUs in `ecommerce_finish_assets` that should receive identical URLs. */
  aliasSkus?: string[];
  /** Matching `finish_intake.canonical_sku` (when intake uses long SKU). */
  intakeCanonicalSku?: string;
  /** Force repair even if geometric detector didn't flag (e.g. wrong weave photo). */
  forceRepair?: boolean;
  reasonNote: string;
};

/**
 * Deterministic clean raw-master crop map for the 8 polluted/slivered Sunbrellas +
 * Canvas White (`5453-0000`). All 9 raw masters are 8640x5760 Studio DSLR frames.
 */
const RAW_REPAIR_SPECS: Readonly<Record<string, RawCropSpec>> = {
  "FAB-CAN-WHI": {
    rawFile: "Fabrics/PV205061.JPG",
    crop: { left: 2678, top: 1613, width: 2800, height: 2800 },
    forceRepair: true,
    reasonNote: "Replace chunky basketweave with smooth Sunbrella Canvas White (5453-0000, PV205061.JPG)",
  },
  "FAB-CAN-BLA": {
    rawFile: "Fabrics/PV205042.JPG",
    crop: { left: 2678, top: 1613, width: 2800, height: 2800 },
    aliasSkus: ["FAB-CANVAS-BLACK"],
    intakeCanonicalSku: "FAB-CANVAS-BLACK",
    forceRepair: true,
    reasonNote: "Remove baked-in crop-box frame via clean raw interior crop (PV205042.JPG)",
  },
  "FAB-CAN-NAV": {
    rawFile: "Fabrics/PV205034.JPG",
    crop: { left: 2400, top: 1613, width: 2800, height: 2800 },
    aliasSkus: ["FAB-CANVAS-NAVY"],
    intakeCanonicalSku: "FAB-CANVAS-NAVY",
    forceRepair: true,
    reasonNote: "Remove baked-in crop-box frame via clean raw interior crop (PV205034.JPG)",
  },
  "FAB-CRU-ASH": {
    rawFile: "Fabrics/PV205088.JPG",
    crop: { left: 2678, top: 1613, width: 2800, height: 2800 },
    aliasSkus: ["FAB-CRUSH-ASH"],
    intakeCanonicalSku: "FAB-CRUSH-ASH",
    forceRepair: true,
    reasonNote: "Remove baked-in crop-box frame via clean raw interior crop (PV205088.JPG)",
  },
  "FAB-CAB-CLA": {
    rawFile: "Fabrics/PV205022.JPG",
    crop: { left: 2074, top: 1498, width: 3550, height: 3550 },
    aliasSkus: ["FAB-CABANA-CLASSIC"],
    intakeCanonicalSku: "FAB-CABANA-CLASSIC",
    forceRepair: true,
    reasonNote: "Eliminate right-edge white studio sliver via pure stripe interior crop (PV205022.JPG)",
  },
  "FAB-RIT-NEC": {
    rawFile: "Fabrics/PV205027.JPG",
    crop: { left: 2800, top: 1613, width: 2800, height: 2800 },
    aliasSkus: ["FAB-RITSY-NECTAR"],
    intakeCanonicalSku: "FAB-RITSY-NECTAR",
    forceRepair: true,
    reasonNote: "Remove baked-in crop-box frame via clean raw interior crop (PV205027.JPG)",
  },
  "FAB-HER-PAP": {
    rawFile: "Fabrics/PV205019.JPG",
    crop: { left: 2678, top: 1613, width: 2800, height: 2800 },
    aliasSkus: ["FAB-HERITAGE-PAPYRUS"],
    intakeCanonicalSku: "FAB-HERITAGE-PAPYRUS",
    forceRepair: true,
    reasonNote: "Remove baked-in crop-box frame via clean raw interior crop (PV205019.JPG)",
  },
  "FAB-SHE-LIN": {
    rawFile: "Fabrics/PV205051.JPG",
    crop: { left: 2678, top: 1613, width: 2800, height: 2800 },
    aliasSkus: ["FAB-SHELTER-LINEN"],
    intakeCanonicalSku: "FAB-SHELTER-LINEN",
    forceRepair: true,
    reasonNote: "Remove baked-in crop-box frame via clean raw interior crop (PV205051.JPG)",
  },
  "FAB-DUM-STU": {
    rawFile: "Fabrics/PV205076.JPG",
    crop: { left: 2678, top: 1613, width: 2800, height: 2800 },
    aliasSkus: ["FAB-DUMONT-STUCCO"],
    intakeCanonicalSku: "FAB-DUMONT-STUCCO",
    forceRepair: true,
    reasonNote: "Remove baked-in crop-box frame via clean raw interior crop (PV205076.JPG)",
  },
  "FAB-MET-CLO": {
    rawFile: "Fabrics/PV205084.JPG",
    crop: { left: 2400, top: 1400, width: 3200, height: 3200 },
    aliasSkus: ["FAB-METAMORPHIC-CLOUD"],
    intakeCanonicalSku: "FAB-METAMORPHIC-CLOUD",
    forceRepair: true,
    reasonNote: "Remove baked-in crop-box frame via clean raw interior crop (PV205084.JPG)",
  },
};

type Decoded = { data: Buffer; w: number; h: number };

async function decodeRgb(buf: Buffer): Promise<Decoded> {
  const { data, info } = await sharp(buf, { limitInputPixels: false })
    .rotate()
    .removeAlpha()
    .toColourspace("srgb")
    .raw()
    .toBuffer({ resolveWithObject: true });
  return { data, w: info.width, h: info.height };
}

function sha256Of(buf: Buffer): string {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

async function fetchImage(url: string): Promise<{ status: number; buf: Buffer | null }> {
  const res = await fetch(url, { cache: "no-store" });
  if (!res.ok) return { status: res.status, buf: null };
  return { status: res.status, buf: Buffer.from(await res.arrayBuffer()) };
}

async function renderPairFromRawCrop(
  rawPath: string,
  crop: { left: number; top: number; width: number; height: number },
): Promise<{ texture: Buffer; thumb: Buffer }> {
  const texture = await sharp(rawPath, { limitInputPixels: false })
    .rotate()
    .extract(crop)
    .resize(TEXTURE_PX, TEXTURE_PX, { kernel: "lanczos3", fit: "fill" })
    .jpeg({ quality: 92, chromaSubsampling: "4:4:4", mozjpeg: true })
    .toBuffer();
  const thumb = await sharp(texture)
    .resize(THUMB_PX, THUMB_PX, { kernel: "lanczos3", fit: "fill" })
    .jpeg({ quality: 90, chromaSubsampling: "4:4:4", mozjpeg: true })
    .toBuffer();
  return { texture, thumb };
}

async function renderPairFromInset(
  buf: Buffer,
  insetFrac: number,
): Promise<{ texture: Buffer; thumb: Buffer }> {
  const meta = await sharp(buf, { limitInputPixels: false }).rotate().metadata();
  const w = meta.width ?? TEXTURE_PX;
  const h = meta.height ?? TEXTURE_PX;
  const short = Math.min(w, h);
  const side = Math.max(64, Math.round(short * (1 - 2 * insetFrac)));
  const left = Math.max(0, Math.round((w - side) / 2));
  const top = Math.max(0, Math.round((h - side) / 2));
  const texture = await sharp(buf, { limitInputPixels: false })
    .rotate()
    .extract({ left, top, width: side, height: side })
    .resize(TEXTURE_PX, TEXTURE_PX, { kernel: "lanczos3", fit: "fill" })
    .jpeg({ quality: 92, chromaSubsampling: "4:4:4", mozjpeg: true })
    .toBuffer();
  const thumb = await sharp(texture)
    .resize(THUMB_PX, THUMB_PX, { kernel: "lanczos3", fit: "fill" })
    .jpeg({ quality: 90, chromaSubsampling: "4:4:4", mozjpeg: true })
    .toBuffer();
  return { texture, thumb };
}

function edgeSummary(dec: Decoded): string {
  const { data: rgb, w, h } = dec;
  const n = w;
  const luma = (x: number, y: number) => {
    const i = (y * n + x) * 3;
    return 0.2126 * rgb[i]! + 0.7152 * rgb[i + 1]! + 0.0722 * rgb[i + 2]!;
  };
  const meanBox = (x0: number, x1: number, y0: number, y1: number) => {
    let s = 0;
    let c = 0;
    for (let y = y0; y < y1; y += 2) {
      for (let x = x0; x < x1; x += 2) {
        s += luma(x, y);
        c++;
      }
    }
    return c ? Math.round(s / c) : 0;
  };
  const core = meanBox(Math.floor(w * 0.3), Math.floor(w * 0.7), Math.floor(h * 0.3), Math.floor(h * 0.7));
  const top16 = meanBox(Math.floor(w * 0.1), Math.floor(w * 0.9), 0, 16);
  const bot16 = meanBox(Math.floor(w * 0.1), Math.floor(w * 0.9), h - 16, h);
  const left16 = meanBox(0, 16, Math.floor(h * 0.1), Math.floor(h * 0.9));
  const right16 = meanBox(w - 16, w, Math.floor(h * 0.1), Math.floor(h * 0.9));
  return `coreL=${core} edges16=[T:${top16},B:${bot16},L:${left16},R:${right16}]`;
}

async function verifyCleanPair(
  sku: string,
  texture: Buffer,
  thumb: Buffer,
): Promise<string | null> {
  const t = await decodeRgb(texture);
  if (t.w !== TEXTURE_PX || t.h !== TEXTURE_PX) {
    return `${sku}: texture dimensions ${t.w}x${t.h} != ${TEXTURE_PX}x${TEXTURE_PX}`;
  }
  const th = await decodeRgb(thumb);
  if (th.w !== THUMB_PX || th.h !== THUMB_PX) {
    return `${sku}: thumb dimensions ${th.w}x${th.h} != ${THUMB_PX}x${THUMB_PX}`;
  }
  const tp = detectPollutedSwatchFrame(t.data, t.w, t.h, { maxInsetFrac: 0.12, minStepLuma: 14 });
  if (tp.polluted) return `${sku}: texture polluted (${tp.reason})`;
  const te = detectSwatchEdgeBorderOrSliver(t.data, t.w, t.h);
  if (te.flagged) return `${sku}: texture edge/ring flagged (${te.reason})`;
  const hp = detectPollutedSwatchFrame(th.data, th.w, th.h, { maxInsetFrac: 0.12, minStepLuma: 14 });
  if (hp.polluted) return `${sku}: thumb polluted (${hp.reason})`;
  const he = detectSwatchEdgeBorderOrSliver(th.data, th.w, th.h);
  if (he.flagged) return `${sku}: thumb edge/ring flagged (${he.reason})`;
  if (detectSyntheticThreeBandStripe(t.data, t.w, t.h)) {
    return `${sku}: synthetic 3-band stripe detected`;
  }
  return null;
}

async function main(): Promise<number> {
  const db = getDb();
  console.log(`=== Swatch Borders & Canvas White Remediation (${APPLY ? "APPLY" : "DRY-RUN"}) ===`);

  const skus32 = ECOMMERCE_32_FINISHES.map((f) => f.sku);
  const finishRows = await db
    .select()
    .from(ecommerce_finish_assets)
    .where(inArray(ecommerce_finish_assets.sku, skus32));
  const finishBySku = new Map(finishRows.map((r) => [r.sku, r]));

  type Planned = {
    sku: string;
    displayName: string;
    rawFile: string;
    reason: string;
    beforeSha8: string;
    beforeMetrics: string;
    afterMetrics: string;
    texture: Buffer;
    thumb: Buffer;
    sha256: string;
    aliasSkus: string[];
    intakeCanonicalSku?: string;
  };

  const plans: Planned[] = [];
  let auditedOk = 0;
  let flaggedCount = 0;

  for (const def of ECOMMERCE_32_FINISHES) {
    const row = finishBySku.get(def.sku);
    const url = row?.texture_2k_url ?? null;
    if (!url) {
      console.error(`[ERROR] ${def.sku}: missing texture_2k_url`);
      return 1;
    }
    const fetched = await fetchImage(url);
    if (!fetched.buf) {
      console.error(`[ERROR] ${def.sku}: HTTP ${fetched.status} for ${url}`);
      return 1;
    }
    const dec = await decodeRgb(fetched.buf);
    const pol = detectPollutedSwatchFrame(dec.data, dec.w, dec.h);
    const edge = detectSwatchEdgeBorderOrSliver(dec.data, dec.w, dec.h);
    const syn = detectSyntheticThreeBandStripe(dec.data, dec.w, dec.h);
    const spec = RAW_REPAIR_SPECS[def.sku];
    const beforeSha8 = (row?.texture_sha256 ?? sha256Of(fetched.buf)).slice(0, 8);
    const beforeMetrics = edgeSummary(dec);

    const needsRepair = Boolean(pol.polluted || edge.flagged || syn || spec?.forceRepair);
    if (!needsRepair) {
      auditedOk += 1;
      console.log(`[CLEAN ] ${def.sku.padEnd(18)} sha8=${beforeSha8} ${beforeMetrics}`);
      continue;
    }

    flaggedCount += 1;
    const reason = [
      pol.polluted ? `polluted(${pol.reason})` : null,
      edge.flagged ? `edge(${edge.reason})` : null,
      syn ? "synthetic_stripe" : null,
      spec?.reasonNote ?? null,
    ]
      .filter(Boolean)
      .join(" | ");

    let built: { texture: Buffer; thumb: Buffer } | null = null;
    let usedRawFile = row?.source_filename ?? `${def.sku}.jpg`;

    if (spec) {
      const absRaw = path.join(HIGH_REZ_ROOT, spec.rawFile);
      if (!fs.existsSync(absRaw)) {
        console.error(`[ERROR] ${def.sku}: missing raw master ${absRaw}`);
        return 1;
      }
      usedRawFile = spec.rawFile;
      built = await renderPairFromRawCrop(absRaw, spec.crop);
    } else {
      // Fallback: check source_filename in HighRezImages, else inset crop
      const candidate = row?.source_filename
        ? path.join(HIGH_REZ_ROOT, row.source_filename.replace(/^.*HighRezImages[\\/]/i, ""))
        : null;
      if (candidate && fs.existsSync(candidate)) {
        const meta = await sharp(candidate, { limitInputPixels: false }).rotate().metadata();
        const rw = meta.width ?? 0;
        const rh = meta.height ?? 0;
        const short = Math.min(rw, rh);
        const side = Math.round(short * (def.category === "powder" ? 0.38 : 0.5));
        built = await renderPairFromRawCrop(candidate, {
          left: Math.round((rw - side) / 2),
          top: Math.round((rh - side) / 2),
          width: side,
          height: side,
        });
        usedRawFile = row!.source_filename!;
      } else {
        const inset = pol.cropInsetFrac ?? DEFAULT_POLLUTION_INSET_FRAC;
        built = await renderPairFromInset(fetched.buf, inset);
      }
    }

    const qaErr = await verifyCleanPair(def.sku, built.texture, built.thumb);
    if (qaErr) {
      console.error(`[FAIL  ] ${qaErr}`);
      return 1;
    }

    const afterDec = await decodeRgb(built.texture);
    const afterSha = sha256Of(built.texture);
    const afterMetrics = edgeSummary(afterDec);
    console.log(
      `[REPAIR] ${def.sku.padEnd(18)} ${beforeSha8} -> ${afterSha.slice(0, 8)} | before(${beforeMetrics}) -> after(${afterMetrics}) | ${reason}`,
    );

    plans.push({
      sku: def.sku,
      displayName: def.displayName,
      rawFile: usedRawFile,
      reason,
      beforeSha8,
      beforeMetrics,
      afterMetrics,
      texture: built.texture,
      thumb: built.thumb,
      sha256: afterSha,
      aliasSkus: spec?.aliasSkus ?? [],
      intakeCanonicalSku: spec?.intakeCanonicalSku,
    });
  }

  console.log(
    `\nAudit summary: ${auditedOk} clean, ${flaggedCount} planned for repair (${plans.length} built & pre-verified).`,
  );

  if (!APPLY) {
    console.log("Dry-run complete. Re-run with --apply to upload and update Postgres.");
    return 0;
  }

  const supabase = getSupabaseAdmin();
  const auditRows: Array<Record<string, unknown>> = [];

  for (const p of plans) {
    const texPath = `finishes/${p.sku}/texture-2048.jpg`;
    const thumbPath = `finishes/${p.sku}/swatch-512.jpg`;
    const sha8 = p.sha256.slice(0, 8);

    const upTex = await supabase.storage.from(PRODUCT_IMAGES_BUCKET).upload(texPath, p.texture, {
      contentType: "image/jpeg",
      upsert: true,
      cacheControl: "31536000",
    });
    if (upTex.error) {
      throw new Error(`Storage upload ${texPath}: ${upTex.error.message}`);
    }

    const upThumb = await supabase.storage.from(PRODUCT_IMAGES_BUCKET).upload(thumbPath, p.thumb, {
      contentType: "image/jpeg",
      upsert: true,
      cacheControl: "31536000",
    });
    if (upThumb.error) {
      throw new Error(`Storage upload ${thumbPath}: ${upThumb.error.message}`);
    }

    const textureUrl = `${getPublicObjectUrl(PRODUCT_IMAGES_BUCKET, texPath)}?v=${sha8}`;
    const thumbUrl = `${getPublicObjectUrl(PRODUCT_IMAGES_BUCKET, thumbPath)}?v=${sha8}`;
    const now = new Date();

    const targetSkus = [p.sku, ...p.aliasSkus];
    await db
      .update(ecommerce_finish_assets)
      .set({
        display_name: p.displayName,
        texture_2k_url: textureUrl,
        swatch_thumb_url: thumbUrl,
        texture_sha256: p.sha256,
        source_type: "studio_photo",
        source_filename: p.rawFile,
        texture_width_px: TEXTURE_PX,
        texture_height_px: TEXTURE_PX,
        quality_status: "photoshoot_verified",
        updated_at: now,
      })
      .where(inArray(ecommerce_finish_assets.sku, targetSkus));

    if (p.intakeCanonicalSku) {
      await db
        .update(finish_intake)
        .set({
          texture_2048_url: textureUrl,
          thumb_512_url: thumbUrl,
          texture_sha256: p.sha256,
          updated_at: now,
        })
        .where(
          or(
            eq(finish_intake.canonical_sku, p.intakeCanonicalSku),
            eq(finish_intake.source_key, p.rawFile),
          ),
        );
    }

    auditRows.push({
      sku: p.sku,
      aliases: p.aliasSkus,
      intakeCanonicalSku: p.intakeCanonicalSku ?? null,
      beforeSha8: p.beforeSha8,
      afterSha8: sha8,
      beforeMetrics: p.beforeMetrics,
      afterMetrics: p.afterMetrics,
      textureUrl,
    });
    console.log(`[APPLIED] ${p.sku.padEnd(18)} -> ${texPath}?v=${sha8} (aliases: ${p.aliasSkus.join(",") || "none"})`);
  }

  await writePortalAuditEntry({
    actor: { email: null, label: "System" },
    actionType: "media_uploaded",
    entityType: "finish",
    entityId: "32-finishes",
    entitySku: "32-FINISHES",
    summary: `Strike F swatch repair: ${plans.length} finishes re-cropped from raw studio masters (zero borders/slivers, Canvas White 5453-0000)`,
    afterState: {
      script: "remediate-swatch-borders-and-canvas-white",
      repaired: auditRows,
    },
    undoable: false,
  });

  // Live Post-Apply Verification across ALL 32 canonical finishes
  console.log("\n=== POST-APPLY LIVE VERIFICATION (ALL 32 FINISHES) ===");
  const postRows = await db
    .select()
    .from(ecommerce_finish_assets)
    .where(inArray(ecommerce_finish_assets.sku, skus32));
  const postMap = new Map(postRows.map((r) => [r.sku, r]));

  let http200 = 0;
  let postPolluted = 0;
  let postEdgeFlagged = 0;

  for (const def of ECOMMERCE_32_FINISHES) {
    const r = postMap.get(def.sku);
    const url = r?.texture_2k_url ?? "";
    const fetched = await fetchImage(url);
    if (fetched.status === 200 && fetched.buf) {
      http200 += 1;
      const dec = await decodeRgb(fetched.buf);
      const pol = detectPollutedSwatchFrame(dec.data, dec.w, dec.h);
      const edge = detectSwatchEdgeBorderOrSliver(dec.data, dec.w, dec.h);
      if (pol.polluted) {
        postPolluted += 1;
        console.error(`  [POST-FAIL POLLUTED] ${def.sku}: ${pol.reason}`);
      }
      if (edge.flagged) {
        postEdgeFlagged += 1;
        console.error(`  [POST-FAIL EDGE]     ${def.sku}: ${edge.reason}`);
      }
      if (!pol.polluted && !edge.flagged) {
        console.log(`  [LIVE OK] ${def.sku.padEnd(18)} HTTP 200 | sha8=${(r?.texture_sha256 ?? "").slice(0, 8)} | ${edgeSummary(dec)}`);
      }
    } else {
      console.error(`  [POST-FAIL HTTP]     ${def.sku}: status=${fetched.status}`);
    }
  }

  console.log(
    JSON.stringify(
      {
        totalCanonical: ECOMMERCE_32_FINISHES.length,
        http200,
        postPolluted,
        postEdgeFlagged,
        repairedCount: plans.length,
      },
      null,
      2,
    ),
  );

  if (http200 !== 32 || postPolluted > 0 || postEdgeFlagged > 0) {
    return 1;
  }
  return 0;
}

main()
  .then(async (code) => {
    await closeDb();
    process.exit(code);
  })
  .catch(async (err) => {
    console.error(err);
    await closeDb();
    process.exit(1);
  });

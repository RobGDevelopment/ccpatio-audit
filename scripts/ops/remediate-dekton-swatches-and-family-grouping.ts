/**
 * Strike J — Dekton swatch truth + Website Family title scrub.
 *
 *   1. Re-crops all 6 DKT-* finishes from the visually verified 8640x5760 / 5760x8640
 *      `HighRezImages/Dekton/` DSLR masters (clean 100% slab-interior squares), fixing the
 *      synthetic dark `DKT-LUMINA` sine-wave and the swapped Aura/Strato/Aldem/Entzo/Nilium
 *      crops + scrambled storage paths. `PWD-OIL-RUB-BRONZE` is re-cropped from its true
 *      `PowderCoat/PV205104.JPG` master (it had been cut from the black PV205107 frame).
 *   2. Audits ALL 32 canonical finishes with `detectPollutedSwatchFrame`,
 *      `detectSwatchEdgeBorderOrSliver` and the Strike J high-frequency sharpness /
 *      anti-synthetic-wave detector. Finishes that are procedural placeholders AND have no
 *      studio master (the 4 Ultraleathers + PWD-FANUC-GRAY) are replaced by an honest, clean
 *      flat-colour `synthetic_fallback` / `placeholder_lowres` swatch from the roster hex
 *      (never a wave / stripe / vignette / frame) until a real photoshoot lands.
 *   3. Uploads 2048 + 512 JPEGs to Supabase Storage (`finishes/<SKU>/texture-2048.jpg`,
 *      `swatch-512.jpg`, upsert, 1y cache), updates `ecommerce_finish_assets` (canonical +
 *      `STN-DKT-*` alias rows) AND `finish_intake` (canonical/proposed SKU, display name,
 *      crop box, `?v=<sha8>` URLs, sha256), and writes one `portal_audit_log` row.
 *   4. Scrubs `[Fin-...]` / `[FIN-...]` brackets (case-insensitive) from
 *      `ecommerce_listings.storefront_display_title` and proves `FIN-BRV-COF-TAB-28X42`
 *      groups inside the Bravada Coffee Table Website Family.
 *
 * Default: --dry-run (no Storage / DB writes).  Apply: --apply
 *   npx dotenv -e .env.local -- tsx scripts/ops/remediate-dekton-swatches-and-family-grouping.ts --dry-run
 *   npx dotenv -e .env.local -- tsx scripts/ops/remediate-dekton-swatches-and-family-grouping.ts --apply
 */
import { loadEnvConfig } from "@next/env";
loadEnvConfig(process.cwd());

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import sharp from "sharp";
import { closeDb, getDb } from "../../src/server/db/client";
import {
  ecommerce_finish_assets,
  ecommerce_listings,
  finish_intake,
} from "../../src/server/db/schema";
import { ECOMMERCE_32_FINISHES } from "../../src/server/ecommerce/ecommerce-32-finish-roster";
import { writePortalAuditEntry } from "../../src/server/ecommerce/portal-audit-log";
import {
  buildWebsiteFamilyCards,
  websiteFamilyKeyFor,
} from "../../src/server/ecommerce/website-families";
import {
  getPublicObjectUrl,
  getSupabaseAdmin,
  PRODUCT_IMAGES_BUCKET,
} from "../../src/lib/supabase-storage";
import {
  detectPollutedSwatchFrame,
  detectSwatchEdgeBorderOrSliver,
} from "./lib/swatch-pollution-detect";
import { detectSyntheticWaveOrGradient } from "./lib/swatch-sharpness-detect";
import {
  FORBIDDEN_LUMINA_SHA_PREFIXES,
  NO_MASTER_PLACEHOLDER_SKUS,
  RAW_FINISH_SPECS,
  type RawFinishSpec,
} from "./lib/dekton-master-map";

const APPLY = process.argv.includes("--apply");
const HIGH_REZ_ROOT = "C:\\Workspace\\ccpatio-media-staging\\HighRezImages";
const TEXTURE_PX = 2048;
const THUMB_PX = 512;
const RAW_SPECS = RAW_FINISH_SPECS;
type RawSpec = RawFinishSpec;
const NO_MASTER_PLACEHOLDER_SET = new Set<string>(NO_MASTER_PLACEHOLDER_SKUS);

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
  crop: RawSpec["crop"],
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

async function renderFlatPlaceholder(hex: string): Promise<{ texture: Buffer; thumb: Buffer }> {
  const texture = await sharp({
    create: { width: TEXTURE_PX, height: TEXTURE_PX, channels: 3, background: hex },
  })
    .jpeg({ quality: 92, chromaSubsampling: "4:4:4", mozjpeg: true })
    .toBuffer();
  const thumb = await sharp(texture)
    .resize(THUMB_PX, THUMB_PX, { kernel: "lanczos3", fit: "fill" })
    .jpeg({ quality: 90, chromaSubsampling: "4:4:4", mozjpeg: true })
    .toBuffer();
  return { texture, thumb };
}

type AuditResult = { clean: boolean; reasons: string[]; flatSolid: boolean; metrics: string };

async function auditBuffer(buf: Buffer): Promise<AuditResult> {
  const dec = await decodeRgb(buf);
  const pol = detectPollutedSwatchFrame(dec.data, dec.w, dec.h, { maxInsetFrac: 0.12, minStepLuma: 14 });
  const edge = detectSwatchEdgeBorderOrSliver(dec.data, dec.w, dec.h);
  const syn = detectSyntheticWaveOrGradient(dec.data, dec.w, dec.h);
  const reasons: string[] = [];
  if (pol.polluted) reasons.push(`polluted(${pol.reason})`);
  if (edge.flagged) reasons.push(`edge(${edge.reason})`);
  if (syn.flagged) reasons.push(`${syn.kind}(${syn.reason})`);
  const m = syn.metrics;
  return {
    clean: reasons.length === 0,
    reasons,
    flatSolid: syn.flatSolid,
    metrics: `lap=${m.lapMean.toFixed(2)} noiseP10=${m.noiseFloorP10.toFixed(2)} lowStd=${m.lowFreqStd.toFixed(1)} wave=${m.waveDominance.toFixed(2)}`,
  };
}

async function verifyPair(sku: string, texture: Buffer, thumb: Buffer): Promise<string | null> {
  const t = await decodeRgb(texture);
  if (t.w !== TEXTURE_PX || t.h !== TEXTURE_PX) return `${sku}: texture ${t.w}x${t.h}`;
  const th = await decodeRgb(thumb);
  if (th.w !== THUMB_PX || th.h !== THUMB_PX) return `${sku}: thumb ${th.w}x${th.h}`;
  const a = await auditBuffer(texture);
  if (!a.clean) return `${sku}: texture ${a.reasons.join("; ")}`;
  const b = await auditBuffer(thumb);
  if (!b.clean) return `${sku}: thumb ${b.reasons.join("; ")}`;
  return null;
}

type Planned = {
  sku: string;
  displayName: string;
  kind: "studio_master" | "flat_placeholder";
  rawFile: string | null;
  identity: string;
  texture: Buffer;
  thumb: Buffer;
  sha256: string;
  aliasSkus: string[];
  spec: RawSpec | null;
  before: { url: string | null; sha8: string; sourceFile: string | null };
};

const FIN_BRACKET_JS_RE = /\[fin-[^\]]*\]/i;

async function main(): Promise<number> {
  const db = getDb();
  console.log(`=== Strike J: Dekton swatch truth + family grouping (${APPLY ? "APPLY" : "DRY-RUN"}) ===`);

  const skus32 = ECOMMERCE_32_FINISHES.map((f) => f.sku);
  const defBySku = new Map(ECOMMERCE_32_FINISHES.map((f) => [f.sku, f] as const));
  const finishRows = await db
    .select()
    .from(ecommerce_finish_assets)
    .where(inArray(ecommerce_finish_assets.sku, skus32));
  const finishBySku = new Map(finishRows.map((r) => [r.sku, r]));

  // ── 1. Live audit of all 32 ─────────────────────────────────────────────
  console.log("\n--- LIVE AUDIT (before) ---");
  const liveFlag = new Map<string, AuditResult>();
  for (const def of ECOMMERCE_32_FINISHES) {
    const row = finishBySku.get(def.sku);
    const url = row?.texture_2k_url ?? null;
    if (!url) {
      console.error(`[ERROR] ${def.sku}: missing texture_2k_url`);
      return 1;
    }
    const fetched = await fetchImage(url);
    if (!fetched.buf) {
      console.error(`[ERROR] ${def.sku}: HTTP ${fetched.status}`);
      return 1;
    }
    const a = await auditBuffer(fetched.buf);
    liveFlag.set(def.sku, a);
    console.log(
      `[${a.clean ? "CLEAN " : "FLAGGED"}] ${def.sku.padEnd(20)} sha8=${(row?.texture_sha256 ?? sha256Of(fetched.buf)).slice(0, 8)} ${a.metrics}${a.clean ? "" : " :: " + a.reasons.join("; ")}`,
    );
  }

  // ── 2. Build plan ─────────────────────────────────────────────────────
  const plans: Planned[] = [];
  for (const spec of RAW_SPECS) {
    const abs = path.join(HIGH_REZ_ROOT, spec.rawFile);
    if (!fs.existsSync(abs)) {
      console.error(`[ERROR] ${spec.sku}: missing raw master ${abs}`);
      return 1;
    }
    const built = await renderPairFromRawCrop(abs, spec.crop);
    const qa = await verifyPair(spec.sku, built.texture, built.thumb);
    if (qa) {
      console.error(`[FAIL ] ${qa}`);
      return 1;
    }
    const row = finishBySku.get(spec.sku);
    const sha = sha256Of(built.texture);
    if (spec.sku === "DKT-LUMINA" && FORBIDDEN_LUMINA_SHA_PREFIXES.some((p) => sha.startsWith(p))) {
      console.error("[FAIL ] DKT-LUMINA still hashes to the synthetic wave");
      return 1;
    }
    const after = await auditBuffer(built.texture);
    console.log(
      `[MASTER ] ${spec.sku.padEnd(20)} ${spec.rawFile.padEnd(26)} -> sha8=${sha.slice(0, 8)} ${after.metrics} | ${spec.identity}`,
    );
    plans.push({
      sku: spec.sku,
      displayName: spec.displayName,
      kind: "studio_master",
      rawFile: spec.rawFile,
      identity: spec.identity,
      texture: built.texture,
      thumb: built.thumb,
      sha256: sha,
      aliasSkus: spec.aliasSkus,
      spec,
      before: {
        url: row?.texture_2k_url ?? null,
        sha8: (row?.texture_sha256 ?? "").slice(0, 8),
        sourceFile: row?.source_filename ?? null,
      },
    });
  }

  for (const sku of NO_MASTER_PLACEHOLDER_SET) {
    const live = liveFlag.get(sku);
    if (!live || live.clean) {
      console.log(`[KEEP   ] ${sku.padEnd(20)} live asset already passes the anti-synthetic checks`);
      continue;
    }
    const def = defBySku.get(sku)!;
    const built = await renderFlatPlaceholder(def.hex);
    const qa = await verifyPair(sku, built.texture, built.thumb);
    if (qa) {
      console.error(`[FAIL ] ${qa}`);
      return 1;
    }
    const row = finishBySku.get(sku);
    const sha = sha256Of(built.texture);
    console.log(
      `[PLACEHOLDER] ${sku.padEnd(16)} no studio master -> clean flat ${def.hex} (synthetic_fallback / placeholder_lowres) sha8=${sha.slice(0, 8)} | was: ${live.reasons.join("; ")}`,
    );
    plans.push({
      sku,
      displayName: def.displayName,
      kind: "flat_placeholder",
      rawFile: null,
      identity: `clean flat ${def.hex} placeholder until a real photoshoot`,
      texture: built.texture,
      thumb: built.thumb,
      sha256: sha,
      aliasSkus: [],
      spec: null,
      before: {
        url: row?.texture_2k_url ?? null,
        sha8: (row?.texture_sha256 ?? "").slice(0, 8),
        sourceFile: row?.source_filename ?? null,
      },
    });
  }

  // Any OTHER flagged finish (not covered above) is a hard failure — must be handled explicitly.
  const planned = new Set(plans.map((p) => p.sku));
  const uncovered = [...liveFlag.entries()].filter(([sku, a]) => !a.clean && !planned.has(sku));
  if (uncovered.length) {
    for (const [sku, a] of uncovered) console.error(`[UNCOVERED FLAG] ${sku}: ${a.reasons.join("; ")}`);
    return 1;
  }

  // ── 3. Listing bracket audit ────────────────────────────────────────
  const bracketRows = (await db.execute(
    sql`select id, global_sku, storefront_display_title from ecommerce_listings
        where archived_at is null and storefront_display_title ~* ${String.raw`\[fin-`}`,
  )) as unknown as { rows?: Array<{ id: string; global_sku: string; storefront_display_title: string }> };
  const bracketList = (bracketRows as { rows?: unknown[] }).rows ?? (bracketRows as unknown as unknown[]);
  console.log(`\nListings with [Fin-...] in storefront_display_title: ${(bracketList as unknown[]).length}`);

  console.log(`\nPlan: ${plans.length} finishes to rewrite (${plans.filter((p) => p.kind === "studio_master").length} studio masters, ${plans.filter((p) => p.kind === "flat_placeholder").length} honest placeholders).`);

  if (!APPLY) {
    console.log("Dry-run complete. Re-run with --apply to upload and update Postgres.");
    return 0;
  }

  // ── 4. Apply ──────────────────────────────────────────────────────────
  const supabase = getSupabaseAdmin();
  const auditRows: Array<Record<string, unknown>> = [];
  const now = new Date();

  for (const p of plans) {
    const texPath = `finishes/${p.sku}/texture-2048.jpg`;
    const thumbPath = `finishes/${p.sku}/swatch-512.jpg`;
    const sha8 = p.sha256.slice(0, 8);
    for (const [objPath, body] of [
      [texPath, p.texture],
      [thumbPath, p.thumb],
    ] as const) {
      const up = await supabase.storage.from(PRODUCT_IMAGES_BUCKET).upload(objPath, body, {
        contentType: "image/jpeg",
        upsert: true,
        cacheControl: "31536000",
      });
      if (up.error) throw new Error(`Storage upload ${objPath}: ${up.error.message}`);
    }
    const textureUrl = `${getPublicObjectUrl(PRODUCT_IMAGES_BUCKET, texPath)}?v=${sha8}`;
    const thumbUrl = `${getPublicObjectUrl(PRODUCT_IMAGES_BUCKET, thumbPath)}?v=${sha8}`;

    const isMaster = p.kind === "studio_master";
    await db
      .update(ecommerce_finish_assets)
      .set({
        display_name: p.displayName,
        texture_2k_url: textureUrl,
        swatch_thumb_url: thumbUrl,
        texture_sha256: p.sha256,
        source_type: isMaster ? "studio_photo" : "synthetic_fallback",
        source_filename: p.rawFile,
        texture_width_px: TEXTURE_PX,
        texture_height_px: TEXTURE_PX,
        quality_status: isMaster ? "photoshoot_verified" : "placeholder_lowres",
        updated_at: now,
      })
      .where(inArray(ecommerce_finish_assets.sku, [p.sku, ...p.aliasSkus]));

    if (p.spec) {
      // finish_intake: the row owning this raw file becomes this stone (swaps Entzo/Nilium).
      const spec = p.spec;
      await db
        .update(finish_intake)
        .set({
          canonical_sku: spec.sku,
          proposed_sku: spec.sku,
          display_name: spec.displayName,
          material_class: spec.materialClass,
          texture_2048_url: textureUrl,
          thumb_512_url: thumbUrl,
          texture_sha256: p.sha256,
          raw_source_file: spec.rawFile,
          source_width: spec.rawWidth,
          source_height: spec.rawHeight,
          crop_x: spec.crop.left,
          crop_y: spec.crop.top,
          crop_side_px: spec.crop.width,
          crop_x_norm: (spec.crop.left / spec.rawWidth).toFixed(8),
          crop_y_norm: (spec.crop.top / spec.rawHeight).toFixed(8),
          crop_side_norm: (spec.crop.width / Math.min(spec.rawWidth, spec.rawHeight)).toFixed(8),
          updated_at: now,
        })
        .where(eq(finish_intake.source_key, spec.rawFile));
    }

    auditRows.push({
      sku: p.sku,
      kind: p.kind,
      identity: p.identity,
      rawFile: p.rawFile,
      aliases: p.aliasSkus,
      before: p.before,
      afterSha8: sha8,
      textureUrl,
    });
    console.log(`[APPLIED] ${p.sku.padEnd(20)} -> ${texPath}?v=${sha8}`);
  }

  // ── 5. Scrub [Fin-...] from storefront_display_title (case-insensitive) ──
  const scrub = await db.execute(sql`
    update ecommerce_listings
       set storefront_display_title = nullif(
             btrim(regexp_replace(regexp_replace(storefront_display_title, ${String.raw`\s*\[fin-[^\]]*\]\s*`}, ' ', 'gi'), '\s{2,}', ' ', 'g')),
             ''),
           updated_at = now()
     where storefront_display_title ~* ${String.raw`\[fin-`}
  `);
  console.log(`[SCRUB] storefront_display_title bracket rows updated: ${(scrub as unknown as { count?: number }).count ?? "n/a"}`);

  await writePortalAuditEntry({
    actor: { email: null, label: "System" },
    actionType: "media_uploaded",
    entityType: "finish",
    entityId: "dekton-swatch-truth",
    entitySku: "DKT-*",
    summary: `Strike J: ${plans.length} finishes rewritten (6 Dekton + Bronze from raw masters; ${plans.filter((x) => x.kind === "flat_placeholder").length} synthetic placeholders cleaned); [Fin-...] scrubbed from storefront titles`,
    beforeState: {
      finishes: plans.map((p) => ({ sku: p.sku, ...p.before })),
    },
    afterState: { script: "remediate-dekton-swatches-and-family-grouping", repaired: auditRows },
    undoable: false,
  });

  // ── 6. Post-apply verification ──────────────────────────────────────
  console.log("\n=== POST-APPLY VERIFICATION ===");
  const postRows = await db
    .select()
    .from(ecommerce_finish_assets)
    .where(inArray(ecommerce_finish_assets.sku, [...skus32, ...RAW_SPECS.flatMap((s) => s.aliasSkus)]));
  const postMap = new Map(postRows.map((r) => [r.sku, r]));
  let http200 = 0;
  let flagged = 0;
  let placeholders = 0;
  for (const def of ECOMMERCE_32_FINISHES) {
    const r = postMap.get(def.sku);
    const fetched = await fetchImage(r?.texture_2k_url ?? "");
    if (fetched.status !== 200 || !fetched.buf) {
      console.error(`  [POST-FAIL HTTP] ${def.sku}: ${fetched.status}`);
      continue;
    }
    http200 += 1;
    const a = await auditBuffer(fetched.buf);
    if (!a.clean) {
      flagged += 1;
      console.error(`  [POST-FAIL SYNTH/BORDER] ${def.sku}: ${a.reasons.join("; ")}`);
    }
    if (r?.quality_status === "placeholder_lowres" && NO_MASTER_PLACEHOLDER_SET.has(def.sku)) placeholders += 1;
    console.log(
      `  [LIVE ${a.clean ? "OK  " : "FAIL"}] ${def.sku.padEnd(20)} HTTP 200 sha8=${(r?.texture_sha256 ?? "").slice(0, 8)} ${r?.source_filename ?? "synthetic"} ${a.metrics}`,
    );
  }
  const lumina = postMap.get("DKT-LUMINA");
  const luminaOk = Boolean(lumina?.texture_sha256) && !FORBIDDEN_LUMINA_SHA_PREFIXES.some((p) => lumina!.texture_sha256!.startsWith(p));

  // finish_intake 1:1
  const intakeRows = await db.select().from(finish_intake).where(inArray(finish_intake.material_class, ["dekton", "powder"]));
  let intakeMismatch = 0;
  for (const spec of RAW_SPECS) {
    const asset = postMap.get(spec.sku);
    const intake = intakeRows.find((i) => i.source_key === spec.rawFile);
    const ok =
      Boolean(asset && intake) &&
      intake!.canonical_sku === spec.sku &&
      intake!.texture_2048_url === asset!.texture_2k_url &&
      intake!.texture_sha256 === asset!.texture_sha256;
    if (!ok) {
      intakeMismatch += 1;
      console.error(`  [INTAKE MISMATCH] ${spec.sku} <-> ${spec.rawFile}`);
    }
    for (const alias of spec.aliasSkus) {
      const ar = postMap.get(alias);
      if (ar && ar.texture_2k_url !== asset?.texture_2k_url) {
        intakeMismatch += 1;
        console.error(`  [ALIAS MISMATCH] ${alias}`);
      }
    }
  }

  // Bracket + family grouping proof
  const activeListings = await db
    .select({
      id: ecommerce_listings.id,
      globalSku: ecommerce_listings.global_sku,
      wooSku: ecommerce_listings.woo_sku,
      productName: ecommerce_listings.product_name,
      storefrontDisplayTitle: ecommerce_listings.storefront_display_title,
    })
    .from(ecommerce_listings)
    .where(and(isNull(ecommerce_listings.archived_at)));
  const bracketedTitles = activeListings.filter((l) => FIN_BRACKET_JS_RE.test(l.storefrontDisplayTitle ?? ""));
  const cards = buildWebsiteFamilyCards(
    activeListings.map((l) => ({
      id: l.id,
      globalSku: l.globalSku,
      wooSku: l.wooSku,
      productName: l.productName,
      storefrontDisplayTitle: l.storefrontDisplayTitle,
    })),
  );
  const leakedFamilies = cards.filter(
    (c) => FIN_BRACKET_JS_RE.test(c.familyTitle) || FIN_BRACKET_JS_RE.test(c.familyKey),
  );
  const bravada = cards.find((c) => c.children.some((ch) => ch.globalSku === "FIN-BRV-COF-TAB-28X42"));
  const bravadaOk = Boolean(bravada && /bravada coffee table/i.test(bravada.familyTitle) && bravada.children.length >= 3);
  console.log(
    `  Bravada Coffee Table family: "${bravada?.familyTitle}" key="${bravada?.familyKey}" children=${bravada?.children.length} key(FIN-BRV-COF-TAB-28X42)=${websiteFamilyKeyFor({ globalSku: "FIN-BRV-COF-TAB-28X42", productName: "BRAVADA COFFEE TABLE 28\" x 42\" x 17\" [FIN-BRV-COF-TAB-28X42]", storefrontDisplayTitle: null })}`,
  );

  const summary = {
    totalCanonical: ECOMMERCE_32_FINISHES.length,
    http200,
    syntheticOrBorderFlagged: flagged,
    honestPlaceholders: placeholders,
    luminaNoLongerSyntheticWave: luminaOk,
    intakeMismatch,
    listingsWithBracketedStorefrontTitle: bracketedTitles.length,
    familiesLeakingBrackets: leakedFamilies.length,
    bravadaCoffeeTableGroupsCleanly: bravadaOk,
  };
  console.log(JSON.stringify(summary, null, 2));

  const ok =
    http200 === 32 &&
    flagged === 0 &&
    luminaOk &&
    intakeMismatch === 0 &&
    bracketedTitles.length === 0 &&
    leakedFamilies.length === 0 &&
    bravadaOk;
  return ok ? 0 : 1;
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

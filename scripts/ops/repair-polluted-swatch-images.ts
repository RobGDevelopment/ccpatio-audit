/**
 * finishes:repair-polluted — find + repair swatches whose Intake crop-overlay chrome (dark mask,
 * glow ring, corner grips) was baked into the stored 2048 / 512 JPEGs.
 *
 * Default: --dry-run (download + detect + plan; writes NOTHING to Storage / DB).
 * Apply:   --apply   (upload finishes/{SKU}/texture-2048.jpg + swatch-512.jpg, update
 *                     ecommerce_finish_assets URLs (?v=sha8) + sha256, write one portal_audit_log row).
 *
 * Other flags:  --sku=FAB-XXX-YYY (repeatable / comma list)   --preview (dry-run: write repaired
 * JPEGs under <staging>/processed/_repair-preview/ for eyeballing)
 *
 * Repair priority per polluted SKU
 *   A. clean processed texture in C:\Workspace\ccpatio-media-staging\processed\textures\{SKU}.jpg
 *      (the CV-pipeline output that finishes:upload ships) → re-upload 2048 + 512
 *   B. crop the interior (~68-72% centred square, inside the glow) of the polluted image,
 *      lanczos3 upscale to 2048, derive the 512 thumb
 *   C. FAB-MET-CLO whose stored image is the synthetic 3-horizontal-band placeholder: prefer a REAL
 *      studio photo from HighRezImages (manifest source_file / name match). If none exists the SKU
 *      is skipped (cropping a synthetic placeholder cannot fix it).
 *
 * Usage:
 *   npx dotenv -e .env.local -- tsx scripts/ops/repair-polluted-swatch-images.ts            # dry-run
 *   npx dotenv -e .env.local -- tsx scripts/ops/repair-polluted-swatch-images.ts --apply
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadEnvConfig } from "@next/env";
import sharp from "sharp";
import {
  OUT_ROOT,
  RAW_ROOT,
  TEXTURE_DIR,
  THUMB_DIR,
  listRawStudioPhotos,
} from "./lib/swatch-cv-pipeline";
import {
  DEFAULT_POLLUTION_INSET_FRAC,
  detectPollutedSwatchFrame,
  detectSyntheticThreeBandStripe,
} from "./lib/swatch-pollution-detect";

loadEnvConfig(process.cwd());

const MANIFEST_PATH = path.join(OUT_ROOT, "manifest.json");
const PREVIEW_DIR = path.join(OUT_ROOT, "_repair-preview");
const TEXTURE_PX = 2048;
const THUMB_PX = 512;
/** Fraction of the shorter raw-photo edge kept for a centre crop (avoids studio-table borders). */
const RAW_CENTER_FRAC = 0.75;
const METAMORPHIC_CLOUD = "FAB-MET-CLO";
/**
 * After a repair, chrome could only survive as a strong edge within the outer few % of the new frame.
 * Anything deeper / subtler is genuine fabric content (lens vignette, dark weave), not overlay residue.
 */
const POST_REPAIR_SCAN = { maxInsetFrac: 0.1, minStepLuma: 18 } as const;

type Raw = { data: Buffer; w: number; h: number };

type ManifestInfo = { source_type: string | null; source_file: string | null };

export type RepairStatus = "repaired" | "clean" | "skipped" | "error";

export type RepairRow = {
  sku: string;
  status: RepairStatus;
  /** A = clean local processed texture, B = interior crop, C = real photo for synthetic stripe. */
  strategy?: "A" | "B" | "C";
  detail: string;
  before?: { texture_2k_url: string | null; swatch_thumb_url: string | null; texture_sha256: string | null };
  after?: { texture_2k_url: string; swatch_thumb_url: string; texture_sha256: string };
};

type Built = {
  strategy: "A" | "B" | "C";
  texture: Buffer;
  thumb: Buffer;
  note: string;
  sourceType?: "studio_photo";
  sourceFile?: string;
};

/* ───────────────────────── image helpers ───────────────────────── */

async function decodeRaw(input: Buffer | string): Promise<Raw> {
  const { data, info } = await sharp(input, { limitInputPixels: false })
    .rotate()
    .removeAlpha()
    .toColourspace("srgb")
    .raw()
    .toBuffer({ resolveWithObject: true });
  return { data, w: info.width, h: info.height };
}

function jpeg(pipeline: sharp.Sharp, quality: number): Promise<Buffer> {
  return pipeline.jpeg({ quality, chromaSubsampling: "4:4:4", mozjpeg: true }).toBuffer();
}

/** Centre-square crop of `fracSide` (0-1) of the shorter edge → `size`² lanczos3 JPEG. */
async function cropSquareToJpeg(
  src: Buffer | string,
  raw: Raw,
  insetFrac: number | null,
  centerFrac: number | null,
  size: number,
  quality: number,
): Promise<Buffer> {
  const short = Math.min(raw.w, raw.h);
  let side: number;
  if (insetFrac != null) side = Math.round(short * (1 - 2 * insetFrac));
  else side = Math.round(short * (centerFrac ?? 1));
  side = Math.max(16, Math.min(side, short));
  const left = Math.round((raw.w - side) / 2);
  const top = Math.round((raw.h - side) / 2);
  return jpeg(
    sharp(src, { limitInputPixels: false })
      .rotate()
      .extract({ left, top, width: side, height: side })
      .resize(size, size, { kernel: "lanczos3", fit: "fill" }),
    quality,
  );
}

function thumbFrom(texture: Buffer): Promise<Buffer> {
  return jpeg(sharp(texture).resize(THUMB_PX, THUMB_PX, { kernel: "lanczos3", fit: "fill" }), 90);
}

const sha256Of = (buf: Buffer) => crypto.createHash("sha256").update(buf).digest("hex");

async function download(url: string): Promise<Buffer> {
  const res = await fetch(url, { cache: "no-store" });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  return Buffer.from(await res.arrayBuffer());
}

/** Verify a freshly built pair really is clean at both sizes and has the right dimensions. */
async function assertClean(texture: Buffer, thumb: Buffer, isMetClo: boolean): Promise<string | null> {
  const t = await decodeRaw(texture);
  if (t.w !== TEXTURE_PX || t.h !== TEXTURE_PX) return `texture is ${t.w}x${t.h}, need ${TEXTURE_PX}²`;
  const th = await decodeRaw(thumb);
  if (th.w !== THUMB_PX || th.h !== THUMB_PX) return `thumb is ${th.w}x${th.h}, need ${THUMB_PX}²`;
  const tp = detectPollutedSwatchFrame(t.data, t.w, t.h, POST_REPAIR_SCAN);
  if (tp.polluted) return `texture still polluted: ${tp.reason}`;
  const hp = detectPollutedSwatchFrame(th.data, th.w, th.h, POST_REPAIR_SCAN);
  if (hp.polluted) return `thumb still polluted: ${hp.reason}`;
  if (isMetClo && detectSyntheticThreeBandStripe(t.data, t.w, t.h)) {
    return "texture is still the synthetic 3-band stripe";
  }
  return null;
}

/* ───────────────────────── staging lookups ───────────────────────── */

function loadManifestInfo(): Map<string, ManifestInfo> {
  const out = new Map<string, ManifestInfo>();
  if (!fs.existsSync(MANIFEST_PATH)) return out;
  try {
    const m = JSON.parse(fs.readFileSync(MANIFEST_PATH, "utf8")) as {
      entries?: Array<{ sku: string; source_type?: string; source_file?: string | null }>;
    };
    for (const e of m.entries ?? []) {
      out.set(e.sku, { source_type: e.source_type ?? null, source_file: e.source_file ?? null });
    }
  } catch (error: unknown) {
    throw new Error(
      `Unreadable manifest ${MANIFEST_PATH}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  return out;
}

/** Real studio photo for a SKU (manifest source_file first, then name heuristics for MET-CLO). */
async function findRealPhoto(sku: string, info: ManifestInfo | undefined): Promise<string | null> {
  if (info?.source_type === "studio_photo" && info.source_file) {
    const p = path.isAbsolute(info.source_file) ? info.source_file : path.join(RAW_ROOT, info.source_file);
    if (fs.existsSync(p)) return p;
  }
  if (sku === METAMORPHIC_CLOUD) {
    const photos = await listRawStudioPhotos();
    const hit = photos.find((p) => /metamorphic|cloud/i.test(path.basename(p.filePath)));
    if (hit) return hit.filePath;
  }
  return null;
}

/* ───────────────────────── per-SKU planning ───────────────────────── */

async function buildLocalProcessed(
  sku: string,
  info: ManifestInfo | undefined,
  isMetClo: boolean,
): Promise<{ built: Built | null; why: string }> {
  const texPath = path.join(TEXTURE_DIR, `${sku}.jpg`);
  if (!fs.existsSync(texPath)) return { built: null, why: `no local processed texture ${texPath}` };
  if (isMetClo && info?.source_type === "synthetic_fallback") {
    return { built: null, why: "local processed texture is the synthetic fallback" };
  }
  const texBuf = fs.readFileSync(texPath);
  const raw = await decodeRaw(texBuf);
  if (raw.w !== TEXTURE_PX || raw.h !== TEXTURE_PX) {
    return { built: null, why: `local texture is ${raw.w}x${raw.h}, need ${TEXTURE_PX}²` };
  }
  const p = detectPollutedSwatchFrame(raw.data, raw.w, raw.h);
  if (p.polluted) return { built: null, why: `local processed texture also polluted: ${p.reason}` };
  if (isMetClo && detectSyntheticThreeBandStripe(raw.data, raw.w, raw.h)) {
    return { built: null, why: "local processed texture is a synthetic 3-band stripe" };
  }

  let thumb: Buffer | null = null;
  const thPath = path.join(THUMB_DIR, `${sku}.jpg`);
  if (fs.existsSync(thPath)) {
    const candidate = fs.readFileSync(thPath);
    const th = await decodeRaw(candidate);
    if (th.w === THUMB_PX && th.h === THUMB_PX && !detectPollutedSwatchFrame(th.data, th.w, th.h).polluted) {
      thumb = candidate;
    }
  }
  return {
    built: {
      strategy: "A",
      texture: texBuf,
      thumb: thumb ?? (await thumbFrom(texBuf)),
      note: `clean local processed texture ${texPath}`,
    },
    why: "",
  };
}

async function planOne(
  sku: string,
  remoteTex: Buffer | null,
  remoteThumb: Buffer | null,
  fetchError: string | null,
  info: ManifestInfo | undefined,
  /** DB `ecommerce_finish_assets.source_type` — synthetic_fallback always flags. */
  dbSourceType?: string | null,
): Promise<{ row: Pick<RepairRow, "status" | "strategy" | "detail">; built?: Built }> {
  if (!remoteTex && !fetchError) {
    // Incomplete showroom/DEC rows with no uploaded texture — skip, not error.
    return { row: { status: "skipped", detail: "no texture URL on row" } };
  }
  if (fetchError || !remoteTex) {
    return { row: { status: "error", detail: fetchError ?? "no texture URL on row" } };
  }
  const isMetClo = sku === METAMORPHIC_CLOUD;

  const tex = await decodeRaw(remoteTex);
  const texPol = detectPollutedSwatchFrame(tex.data, tex.w, tex.h);
  let thumbPol = { polluted: false } as ReturnType<typeof detectPollutedSwatchFrame>;
  if (remoteThumb) {
    const th = await decodeRaw(remoteThumb);
    thumbPol = detectPollutedSwatchFrame(th.data, th.w, th.h);
  }
  const stripe =
    dbSourceType === "synthetic_fallback" ||
    detectSyntheticThreeBandStripe(tex.data, tex.w, tex.h);

  if (!texPol.polluted && !thumbPol.polluted && !stripe) {
    return { row: { status: "clean", detail: `${tex.w}x${tex.h}, no overlay chrome` } };
  }
  const findings = [
    texPol.polluted ? `texture: ${texPol.reason}` : null,
    thumbPol.polluted ? `thumb: ${thumbPol.reason}` : null,
    stripe
      ? dbSourceType === "synthetic_fallback"
        ? "DB source_type=synthetic_fallback"
        : "synthetic 3-horizontal-band stripe"
      : null,
  ]
    .filter(Boolean)
    .join(" | ");

  // ── A. clean local processed texture ────────────────────────────────────────────────────
  const local = await buildLocalProcessed(sku, info, isMetClo);
  let built: Built | null = local.built;
  const why: string[] = local.why ? [local.why] : [];

  // ── C. synthetic stripe → real studio photo ─────────────────────────────────────────────
  if (!built && isMetClo && stripe) {
    const photo = await findRealPhoto(sku, info);
    if (photo) {
      const src = fs.readFileSync(photo);
      const raw = await decodeRaw(src);
      const rawPol = detectPollutedSwatchFrame(raw.data, raw.w, raw.h);
      if (rawPol.polluted) {
        why.push(`staged photo ${photo} is itself polluted: ${rawPol.reason}`);
      } else {
        const texture = await cropSquareToJpeg(src, raw, null, RAW_CENTER_FRAC, TEXTURE_PX, 92);
        built = {
          strategy: "C",
          texture,
          thumb: await thumbFrom(texture),
          note: `real studio photo ${photo} (centre ${Math.round(RAW_CENTER_FRAC * 100)}% square) — eyeball before relying on it`,
          sourceType: "studio_photo",
          sourceFile: path.relative(RAW_ROOT, photo).replace(/\\/g, "/"),
        };
      }
    } else {
      why.push("no real studio photo in HighRezImages");
    }
    if (!built) {
      return {
        row: {
          status: "skipped",
          detail: `synthetic stripe, cannot be fixed by cropping (${why.join("; ")}). ${findings}`,
        },
      };
    }
  }

  // ── B. crop the interior of the polluted image ──────────────────────────────────────────
  if (!built) {
    const polluter = texPol.polluted ? texPol : null;
    if (polluter) {
      const inset = polluter.cropInsetFrac ?? DEFAULT_POLLUTION_INSET_FRAC;
      const texture = await cropSquareToJpeg(remoteTex, tex, inset, null, TEXTURE_PX, 92);
      built = {
        strategy: "B",
        texture,
        thumb: await thumbFrom(texture),
        note: `interior crop inset ${(inset * 100).toFixed(1)}% (${Math.round((1 - 2 * inset) * 100)}% centre) → lanczos3 ${TEXTURE_PX}`,
      };
    } else {
      // Only the thumb is polluted: the 2048 is fine, so just regenerate the 512 from it.
      const texture = remoteTex;
      if (tex.w !== TEXTURE_PX || tex.h !== TEXTURE_PX) {
        const resized = await jpeg(
          sharp(remoteTex).resize(TEXTURE_PX, TEXTURE_PX, { kernel: "lanczos3", fit: "fill" }),
          92,
        );
        built = { strategy: "B", texture: resized, thumb: await thumbFrom(resized), note: "rebuilt from texture" };
      } else {
        built = {
          strategy: "B",
          texture,
          thumb: await thumbFrom(texture),
          note: "thumb-only pollution — 512 regenerated from clean 2048",
        };
      }
    }
  }

  const bad = await assertClean(built.texture, built.thumb, isMetClo);
  if (bad) {
    return {
      row: { status: "error", strategy: built.strategy, detail: `repair ${built.strategy} failed QA: ${bad}. ${findings}` },
    };
  }
  return {
    row: { status: "repaired", strategy: built.strategy, detail: `${built.note}. Was: ${findings}` },
    built,
  };
}

/* ───────────────────────── main ───────────────────────── */

function parseSkuFilter(argv: string[]): Set<string> | null {
  const skus = new Set<string>();
  for (const a of argv) {
    if (a.startsWith("--sku=")) {
      for (const s of a.slice(6).split(",")) if (s.trim()) skus.add(s.trim().toUpperCase());
    }
  }
  return skus.size ? skus : null;
}

const CATALOG_FINISH_SKU_RE = /^(?:FAB|PWD|DKT|STN|ULT)-/i;

export async function main(argv = process.argv.slice(2)): Promise<number> {
  const apply = argv.includes("--apply");
  if (apply && argv.includes("--dry-run")) {
    console.error("Choose one of --dry-run (default) or --apply.");
    return 2;
  }
  const preview = argv.includes("--preview");
  const only = parseSkuFilter(argv);
  console.log(`[repair-swatches] mode=${apply ? "APPLY" : "dry-run"}${only ? ` skus=${[...only].join(",")}` : ""}`);

  const { listFinishAssets, finishTextureObjectPath, finishThumbObjectPath, withCacheBustQuery, updateFinishAsset } =
    await import("../../src/server/assets/finish-assets");

  // Scan ALL ecommerce_finish_assets (32 roster + showroom fabrics), not just the 32 filter.
  const allFinishRows = await listFinishAssets();
  const finishRows = only ? allFinishRows.filter((r) => only.has(r.sku)) : allFinishRows;
  console.log(`[repair-swatches] finish_assets rows: ${finishRows.length} (of ${allFinishRows.length} total)`);

  // Also scan finished_goods_catalog FAB/PWD/DKT/STN/ULT image URLs (Dupione Sand, Melon Stone…).
  const { getDb } = await import("../../src/server/db/client");
  const { finished_goods_catalog } = await import("../../src/server/db/schema");
  const { isNotNull, sql } = await import("drizzle-orm");
  const db = getDb();
  const catalogRaw = await db
    .select({
      sku: finished_goods_catalog.global_sku,
      imageUrl: finished_goods_catalog.image_url,
    })
    .from(finished_goods_catalog)
    .where(isNotNull(finished_goods_catalog.image_url));
  const finishSkuSet = new Set(finishRows.map((r) => r.sku.trim().toUpperCase()));
  const catalogRows = catalogRaw.filter((r) => {
    const sku = r.sku.trim().toUpperCase();
    if (!CATALOG_FINISH_SKU_RE.test(sku)) return false;
    if (finishSkuSet.has(sku)) return false; // already covered by finish_assets
    if (only && !only.has(sku)) return false;
    return Boolean(r.imageUrl?.trim());
  });
  console.log(`[repair-swatches] catalog finish images (extra): ${catalogRows.length}`);

  const manifest = loadManifestInfo();

  const results: RepairRow[] = [];
  const pending: Array<{
    row: RepairRow;
    built: Built;
    before: NonNullable<RepairRow["before"]>;
    source: "finish_asset" | "catalog";
  }> = [];

  for (const r of finishRows) {
    const before = {
      texture_2k_url: r.texture_2k_url,
      swatch_thumb_url: r.swatch_thumb_url,
      texture_sha256: r.texture_sha256 ?? null,
    };
    let remoteTex: Buffer | null = null;
    let remoteThumb: Buffer | null = null;
    let fetchError: string | null = null;
    try {
      if (r.texture_2k_url) remoteTex = await download(r.texture_2k_url);
      if (r.swatch_thumb_url) remoteThumb = await download(r.swatch_thumb_url);
    } catch (error: unknown) {
      fetchError = `download failed: ${error instanceof Error ? error.message : String(error)}`;
    }

    let outcome: Awaited<ReturnType<typeof planOne>>;
    try {
      outcome = await planOne(
        r.sku,
        remoteTex,
        remoteThumb,
        fetchError,
        manifest.get(r.sku),
        r.source_type,
      );
    } catch (error: unknown) {
      outcome = {
        row: { status: "error", detail: `analysis failed: ${error instanceof Error ? error.message : String(error)}` },
      };
    }
    const row: RepairRow = { sku: r.sku, before, ...outcome.row };
    results.push(row);
    console.log(
      `[${row.status.padEnd(8)}] ${r.sku}${row.strategy ? ` (${row.strategy})` : ""} — ${row.detail}`,
    );

    if (outcome.built && row.status === "repaired") {
      if (preview && !apply) {
        fs.mkdirSync(PREVIEW_DIR, { recursive: true });
        fs.writeFileSync(path.join(PREVIEW_DIR, `${r.sku}-2048.jpg`), outcome.built.texture);
        fs.writeFileSync(path.join(PREVIEW_DIR, `${r.sku}-512.jpg`), outcome.built.thumb);
      }
      pending.push({ row, built: outcome.built, before, source: "finish_asset" });
    }
  }

  // Catalog-only finish images (single URL → treat as texture, derive thumb).
  for (const c of catalogRows) {
    const sku = c.sku.trim().toUpperCase();
    const before = {
      texture_2k_url: c.imageUrl,
      swatch_thumb_url: null as string | null,
      texture_sha256: null as string | null,
    };
    let remoteTex: Buffer | null = null;
    let fetchError: string | null = null;
    try {
      remoteTex = await download(c.imageUrl!);
    } catch (error: unknown) {
      fetchError = `download failed: ${error instanceof Error ? error.message : String(error)}`;
    }
    let outcome: Awaited<ReturnType<typeof planOne>>;
    try {
      outcome = await planOne(sku, remoteTex, null, fetchError, manifest.get(sku), null);
    } catch (error: unknown) {
      outcome = {
        row: { status: "error", detail: `analysis failed: ${error instanceof Error ? error.message : String(error)}` },
      };
    }
    const row: RepairRow = { sku: `catalog:${sku}`, before, ...outcome.row };
    results.push(row);
    console.log(
      `[${row.status.padEnd(8)}] catalog:${sku}${row.strategy ? ` (${row.strategy})` : ""} — ${row.detail}`,
    );
    if (outcome.built && row.status === "repaired") {
      if (preview && !apply) {
        fs.mkdirSync(PREVIEW_DIR, { recursive: true });
        fs.writeFileSync(path.join(PREVIEW_DIR, `catalog-${sku}-2048.jpg`), outcome.built.texture);
      }
      pending.push({ row, built: outcome.built, before, source: "catalog" });
    }
  }

  if (apply && pending.length) {
    const { getSupabaseAdmin, PRODUCT_IMAGES_BUCKET } = await import("../../src/lib/supabase-storage");
    const { getSupabaseUrl } = await import("../../src/lib/supabase-env");
    const { ensureFinishAssetProvenanceColumns } = await import("../../src/server/assets/finish-assets");
    const base = (getSupabaseUrl() ?? "").replace(/\/$/, "");
    if (!base) throw new Error("NEXT_PUBLIC_SUPABASE_URL required for --apply");
    await ensureFinishAssetProvenanceColumns();
    const supabase = getSupabaseAdmin();

    for (const p of pending) {
      if (p.source === "catalog") {
        const sku = p.row.sku.replace(/^catalog:/, "");
        try {
          const sha256 = sha256Of(p.built.texture);
          const objectPath = `finishes/${sku}/catalog-repaired-2048.jpg`;
          const { error } = await supabase.storage
            .from(PRODUCT_IMAGES_BUCKET)
            .upload(objectPath, p.built.texture, { contentType: "image/jpeg", upsert: true });
          if (error) throw new Error(`upload ${objectPath}: ${error.message}`);
          const textureUrl = withCacheBustQuery(
            `${base}/storage/v1/object/public/${PRODUCT_IMAGES_BUCKET}/${objectPath}`,
            sha256,
          );
          await db
            .update(finished_goods_catalog)
            .set({ image_url: textureUrl })
            .where(sql`upper(${finished_goods_catalog.global_sku}) = ${sku}`);
          p.row.after = {
            texture_2k_url: textureUrl,
            swatch_thumb_url: textureUrl,
            texture_sha256: sha256,
          };
          console.log(`[apply   ] catalog:${sku} → ${objectPath}?v=${sha256.slice(0, 8)} (${p.built.strategy})`);
        } catch (error: unknown) {
          p.row.status = "error";
          p.row.detail = `apply failed: ${error instanceof Error ? error.message : String(error)}`;
          console.error(`[error   ] catalog:${sku} — ${p.row.detail}`);
        }
        continue;
      }

      const sku = p.row.sku;
      try {
        const sha256 = sha256Of(p.built.texture);
        const texPath = finishTextureObjectPath(sku);
        const thPath = finishThumbObjectPath(sku);
        for (const [objectPath, buf] of [
          [texPath, p.built.texture],
          [thPath, p.built.thumb],
        ] as const) {
          const { error } = await supabase.storage
            .from(PRODUCT_IMAGES_BUCKET)
            .upload(objectPath, buf, { contentType: "image/jpeg", upsert: true });
          if (error) throw new Error(`upload ${objectPath}: ${error.message}`);
        }
        const textureUrl = withCacheBustQuery(
          `${base}/storage/v1/object/public/${PRODUCT_IMAGES_BUCKET}/${texPath}`,
          sha256,
        );
        const thumbUrl = withCacheBustQuery(
          `${base}/storage/v1/object/public/${PRODUCT_IMAGES_BUCKET}/${thPath}`,
          sha256,
        );
        // uploaded_by / quality_status are deliberately untouched (disabled-sentinel safe).
        await updateFinishAsset(sku, {
          texture_2k_url: textureUrl,
          swatch_thumb_url: thumbUrl,
          texture_sha256: sha256,
          texture_width_px: TEXTURE_PX,
          texture_height_px: TEXTURE_PX,
          ...(p.built.sourceType
            ? { source_type: p.built.sourceType, source_filename: p.built.sourceFile ?? null }
            : {}),
        });
        p.row.after = { texture_2k_url: textureUrl, swatch_thumb_url: thumbUrl, texture_sha256: sha256 };
        console.log(`[apply   ] ${sku} → ${texPath}?v=${sha256.slice(0, 8)} (${p.built.strategy})`);
      } catch (error: unknown) {
        p.row.status = "error";
        p.row.detail = `apply failed: ${error instanceof Error ? error.message : String(error)}`;
        console.error(`[error   ] ${sku} — ${p.row.detail}`);
      }
    }
  }

  const repaired = results.filter((r) => r.status === "repaired");
  const clean = results.filter((r) => r.status === "clean");
  const skipped = results.filter((r) => r.status === "skipped");
  const errors = results.filter((r) => r.status === "error");

  if (apply && repaired.some((r) => r.after)) {
    try {
      const { writePortalAuditEntry } = await import("../../src/server/ecommerce/portal-audit-log");
      await writePortalAuditEntry({
        actor: { email: null, label: "System" },
        actionType: "media_uploaded",
        entityType: "finish",
        summary: `Repaired ${repaired.length} polluted swatch image(s) (overlay chrome removed); ${skipped.length} skipped, ${errors.length} errors`,
        beforeState: Object.fromEntries(repaired.map((r) => [r.sku, r.before ?? {}])),
        afterState: {
          script: "repair-polluted-swatch-images",
          repaired: repaired.map((r) => ({ sku: r.sku, strategy: r.strategy, after: r.after })),
          skipped: skipped.map((r) => ({ sku: r.sku, detail: r.detail })),
        },
        // Summary row only: per-SKU rollback = re-point URLs from beforeState.
        undoable: false,
      });
      console.log("[audit   ] portal_audit_log summary row written");
    } catch (error: unknown) {
      console.error(`[audit   ] FAILED to write portal_audit_log: ${error instanceof Error ? error.message : error}`);
      errors.push({ sku: "(audit)", status: "error", detail: "portal_audit_log write failed" });
    }
  }

  console.log("\n──────── summary ────────");
  console.log(`mode:      ${apply ? "apply" : "dry-run (nothing written)"}`);
  console.log(`checked:   ${results.length}`);
  console.log(`repaired:  ${repaired.length}${apply ? "" : " (planned)"}${repaired.length ? `  [${repaired.map((r) => `${r.sku}:${r.strategy}`).join(", ")}]` : ""}`);
  console.log(`clean:     ${clean.length}`);
  console.log(`skipped:   ${skipped.length}${skipped.length ? `  [${skipped.map((r) => r.sku).join(", ")}]` : ""}`);
  console.log(`errors:    ${errors.length}${errors.length ? `  [${errors.map((r) => r.sku).join(", ")}]` : ""}`);
  if (!apply && repaired.length) console.log("Re-run with --apply to write the repairs.");
  return errors.length ? 1 : 0;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main()
    .then((code) => process.exit(code))
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}

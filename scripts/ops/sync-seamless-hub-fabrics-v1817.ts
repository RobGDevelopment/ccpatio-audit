/**
 * v1.8.18 — Upload 20 seamless FAB-* textures/thumbs to Hub Supabase Storage SSOT at
 * content-addressed object paths, then point ecommerce_finish_assets at those URLs.
 *
 *   finishes/{SKU}/texture-2048-{textureSha8}.jpg   (immutable, 1-year cache)
 *   finishes/{SKU}/swatch-512-{thumbSha8}.jpg       (immutable, 1-year cache)
 *   finishes/{SKU}/texture-2048.jpg + swatch-512.jpg (legacy Hub paths, upserted, 1-hour cache)
 *
 * A new object path per byte change is the only cache-bust the Supabase CDN cannot serve stale:
 * the v1.8.17 `?v={sha8}` query on a fixed path was already cached with old bytes for a year.
 *
 * Zero wc/v3 mutations. Does NOT touch DKT-* / PWD-* rows.
 *
 *   npx dotenv -e .env.local -- tsx scripts/ops/sync-seamless-hub-fabrics-v1817.ts --dry-run
 *   npx dotenv -e .env.local -- tsx scripts/ops/sync-seamless-hub-fabrics-v1817.ts --apply
 *   npx dotenv -e .env.local -- tsx scripts/ops/sync-seamless-hub-fabrics-v1817.ts --verify
 */
import { loadEnvConfig } from "@next/env";
loadEnvConfig(process.cwd());

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { eq, inArray } from "drizzle-orm";
import { closeDb, getDb } from "../../src/server/db/client";
import { ecommerce_finish_assets } from "../../src/server/db/schema";
import {
  getPublicObjectUrl,
  getSupabaseAdmin,
  PRODUCT_IMAGES_BUCKET,
} from "../../src/lib/supabase-storage";

const APPLY = process.argv.includes("--apply");
const VERIFY_ONLY = process.argv.includes("--verify");
const STAGING = "C:\\Workspace\\ccpatio-media-staging\\processed";
const REPORT = path.join(process.cwd(), "reports", "hub32-seamless");
const IMMUTABLE_CACHE = "31536000";
const LEGACY_CACHE = "3600";
const VERIFY_ORIGIN = "https://www.ccpatio.com";

const FAB_SKUS = [
  "FAB-CAN-NAV",
  "FAB-RUE-COS",
  "FAB-CAN-BLA",
  "FAB-HER-PAP",
  "FAB-CRU-ASH",
  "FAB-KIN-SIL",
  "FAB-SHE-LIN",
  "FAB-DUM-STU",
  "FAB-CAN-WHI",
  "FAB-CAN-HEN",
  "FAB-BEA-ULT",
  "FAB-BLA-MOO",
  "FAB-SNO-CAP",
  "FAB-SAV-ULT",
  "FAB-CAB-CLA",
  "FAB-POS-SAP",
  "FAB-PRE-FAW",
  "FAB-MET-CLO",
  "FAB-RIT-ROS",
  "FAB-RIT-NEC",
] as const;

function textureObjectPath(sku: string, textureSha256: string): string {
  return `finishes/${sku}/texture-2048-${textureSha256.slice(0, 8)}.jpg`;
}

function thumbObjectPath(sku: string, thumbSha256: string): string {
  return `finishes/${sku}/swatch-512-${thumbSha256.slice(0, 8)}.jpg`;
}

function sha256Of(buf: Buffer): string {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

async function uploadWithRetry(
  supabase: ReturnType<typeof getSupabaseAdmin>,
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
    await new Promise((r) => setTimeout(r, 1500 * attempt));
  }
  throw new Error(`Storage upload ${objPath}: ${lastErr}`);
}

function jpegDimensions(buf: Buffer): { width: number; height: number } {
  if (buf[0] !== 0xff || buf[1] !== 0xd8) throw new Error("Not a JPEG");
  let i = 2;
  while (i + 9 < buf.length) {
    if (buf[i] !== 0xff) {
      i++;
      continue;
    }
    while (buf[i] === 0xff) i++;
    const m = buf[i++];
    if (m === 0xd8 || m === 0xd9 || (m >= 0xd0 && m <= 0xd7) || m === 0x01) continue;
    const len = buf.readUInt16BE(i);
    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) {
      return { height: buf.readUInt16BE(i + 3), width: buf.readUInt16BE(i + 5) };
    }
    i += len;
  }
  throw new Error("JPEG SOF marker not found");
}

type FetchProof = {
  url: string;
  status: number;
  acao: string | null;
  cacheControl: string | null;
  bytes: number;
  sha256: string;
  expectedSha256: string;
  match: boolean;
};

/** Full GET (never HEAD) so the proof is the SHA-256 of the exact bytes the CDN serves. */
async function fetchProof(url: string, expectedSha256: string): Promise<FetchProof> {
  let last: FetchProof | null = null;
  for (let attempt = 1; attempt <= 3; attempt++) {
    const res = await fetch(url, { cache: "no-store", headers: { Origin: VERIFY_ORIGIN } });
    const body = Buffer.from(await res.arrayBuffer());
    const sha = sha256Of(body);
    last = {
      url,
      status: res.status,
      acao: res.headers.get("access-control-allow-origin"),
      cacheControl: res.headers.get("cache-control"),
      bytes: body.length,
      sha256: sha,
      expectedSha256,
      match: res.status === 200 && sha === expectedSha256,
    };
    if (last.match && last.acao === "*") return last;
    await new Promise((r) => setTimeout(r, 1200 * attempt));
  }
  return last!;
}

type Planned = {
  sku: string;
  texture: Buffer;
  thumb: Buffer;
  textureSha256: string;
  thumbSha256: string;
  width: number;
  height: number;
  texPath: string;
  thumbPath: string;
  texUrl: string;
  thumbUrl: string;
};

async function main(): Promise<number> {
  fs.mkdirSync(REPORT, { recursive: true });
  const supabase = getSupabaseAdmin();

  const planned: Planned[] = [];
  for (const sku of FAB_SKUS) {
    const texFile = path.join(STAGING, "textures", `${sku}.jpg`);
    const thumbFile = path.join(STAGING, "thumbs", `${sku}.jpg`);
    if (!fs.existsSync(texFile) || !fs.existsSync(thumbFile)) {
      throw new Error(`Missing processed pair for ${sku}`);
    }
    const texture = fs.readFileSync(texFile);
    const thumb = fs.readFileSync(thumbFile);
    const textureSha256 = sha256Of(texture);
    const thumbSha256 = sha256Of(thumb);
    const dims = jpegDimensions(texture);
    const texPath = textureObjectPath(sku, textureSha256);
    const thumbPath = thumbObjectPath(sku, thumbSha256);
    planned.push({
      sku,
      texture,
      thumb,
      textureSha256,
      thumbSha256,
      width: dims.width,
      height: dims.height,
      texPath,
      thumbPath,
      texUrl: getPublicObjectUrl(PRODUCT_IMAGES_BUCKET, texPath),
      thumbUrl: getPublicObjectUrl(PRODUCT_IMAGES_BUCKET, thumbPath),
    });
  }

  if (!APPLY && !VERIFY_ONLY) {
    const db = getDb();
    const existing = await db
      .select()
      .from(ecommerce_finish_assets)
      .where(inArray(ecommerce_finish_assets.sku, [...FAB_SKUS]));
    const bySku = new Map(existing.map((r) => [r.sku, r]));
    for (const p of planned) {
      const before = bySku.get(p.sku);
      console.log(
        `[PLAN] ${p.sku.padEnd(12)} ${p.width}x${p.height} tex=${p.texPath} (${p.texture.length}B) thumb=${p.thumbPath} (${p.thumb.length}B) dbRow=${before ? "yes" : "MISSING"} before=${before?.texture_2k_url?.split("/finishes/")[1] ?? "none"}`,
      );
    }
    const missing = planned.filter((p) => !bySku.has(p.sku)).map((p) => p.sku);
    console.log(`\nDry-run: ${planned.length} fabrics ready, ${planned.length * 2} content-addressed objects + ${planned.length * 2} legacy upserts. DB rows missing: ${missing.length ? missing.join(",") : "none"}.`);
    await closeDb();
    return missing.length ? 1 : 0;
  }

  if (APPLY) {
    const db = getDb();
    const now = new Date();
    for (const p of planned) {
      await uploadWithRetry(supabase, p.texPath, p.texture, IMMUTABLE_CACHE);
      await uploadWithRetry(supabase, p.thumbPath, p.thumb, IMMUTABLE_CACHE);
      await uploadWithRetry(supabase, `finishes/${p.sku}/texture-2048.jpg`, p.texture, LEGACY_CACHE);
      await uploadWithRetry(supabase, `finishes/${p.sku}/swatch-512.jpg`, p.thumb, LEGACY_CACHE);
      const updated = await db
        .update(ecommerce_finish_assets)
        .set({
          texture_2k_url: p.texUrl,
          swatch_thumb_url: p.thumbUrl,
          texture_sha256: p.textureSha256,
          texture_width_px: p.width,
          texture_height_px: p.height,
          quality_status: "photoshoot_verified",
          source_type: "studio_photo",
          source_filename: `seamless-v1818/${p.sku}.jpg`,
          updated_at: now,
          uploaded_by: "v1.8.18-content-addressed-fabrics",
        })
        .where(eq(ecommerce_finish_assets.sku, p.sku))
        .returning({ sku: ecommerce_finish_assets.sku });
      if (updated.length !== 1) {
        throw new Error(`ecommerce_finish_assets update for ${p.sku} touched ${updated.length} rows`);
      }
      console.log(`[UP] ${p.sku.padEnd(12)} ${p.texPath} + ${p.thumbPath} (+ legacy paths) db=1 row`);
    }
  }

  const proofs: Array<{ sku: string; texture: FetchProof; thumb: FetchProof }> = [];
  for (const p of planned) {
    const texture = await fetchProof(p.texUrl, p.textureSha256);
    const thumb = await fetchProof(p.thumbUrl, p.thumbSha256);
    proofs.push({ sku: p.sku, texture, thumb });
    const flag = (f: FetchProof) => `${f.status} ACAO=${f.acao ?? "∅"} sha=${f.match ? "MATCH" : "MISMATCH"}`;
    console.log(`[VERIFY] ${p.sku.padEnd(12)} texture ${flag(texture)} | thumb ${flag(thumb)}`);
  }
  const all = proofs.flatMap((p) => [p.texture, p.thumb]);
  const ok200 = all.filter((f) => f.status === 200).length;
  const okAcao = all.filter((f) => f.acao === "*").length;
  const okSha = all.filter((f) => f.match).length;
  const out = {
    generatedAt: new Date().toISOString(),
    mode: APPLY ? "apply" : "verify",
    scheme: "content-addressed: finishes/{SKU}/texture-2048-{textureSha8}.jpg + swatch-512-{thumbSha8}.jpg",
    counts: { urls: all.length, http200: ok200, acaoStar: okAcao, sha256Match: okSha },
    finishes: planned.map((p) => {
      const proof = proofs.find((x) => x.sku === p.sku)!;
      return {
        sku: p.sku,
        textureSha256: p.textureSha256,
        textureSha8: p.textureSha256.slice(0, 8),
        textureUrl: p.texUrl,
        textureBytes: p.texture.length,
        thumbSha256: p.thumbSha256,
        thumbSha8: p.thumbSha256.slice(0, 8),
        thumbUrl: p.thumbUrl,
        thumbBytes: p.thumb.length,
        proof,
      };
    }),
  };
  const mapPath = path.join(REPORT, "supabase-fab-urls-v1818.json");
  fs.writeFileSync(mapPath, JSON.stringify(out, null, 2));
  console.log(`\nWrote ${mapPath}`);
  console.log(`CONTENT_ADDRESSED_PROOF urls=${all.length} http200=${ok200}/${all.length} acao=${okAcao}/${all.length} sha256=${okSha}/${all.length}`);
  if (APPLY || VERIFY_ONLY) await closeDb().catch(() => undefined);
  return ok200 === all.length && okAcao === all.length && okSha === all.length ? 0 : 1;
}

main()
  .then((code) => process.exit(code))
  .catch(async (err) => {
    console.error(err);
    try {
      await closeDb();
    } catch {
      /* ignore */
    }
    process.exit(1);
  });

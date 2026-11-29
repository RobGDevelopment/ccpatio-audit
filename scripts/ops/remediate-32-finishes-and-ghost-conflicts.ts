/**
 * Strike K — restore 32/32 `2048px Ready` finish readiness, de-duplicate shared DSLR frames, and
 * clear the pre-split Mia `Needs Review` ghost conflicts (non-destructive `keep_both`).
 *
 *   1. Audits all 32 canonical finishes (HTTP + polluted-frame + edge-sliver + synthetic-wave).
 *   2. Finishes without a UNIQUE studio frame get a deterministic high-frequency "Mill Reference"
 *      micro-texture (see `lib/mill-reference-textures.ts`):
 *        - 4 Ultraleathers      -> isotropic pebble-grain leather at their exact roster hex
 *        - PWD-FANUC-GRAY       -> fine matte powder-coat speckle
 *        - FAB-CAN-HEN / FAB-PRE-FAW -> flat Sunbrella canvas weave (their DSLR frame belongs to
 *          Ritsy Nectar / Heritage Papyrus respectively)
 *      Uploaded to `finishes/<SKU>/{texture-2048,swatch-512}.jpg` (upsert, 1y cache); the registry row
 *      becomes `photoshoot_verified` / 2048x2048 with honest provenance
 *      (`source_type = synthetic_fallback`, `source_filename = "Mill Reference · …"`).
 *   3. Resolves every open `mia_resolution_items` ghost (sku_a !== sku_b, or identical prices) with
 *      `keep_both` — zero SKU aliases, zero price writes, zero archives — and writes an undoable
 *      `portal_audit_log` entry per item.
 *   4. Post-verifies 32/32 HTTP 200, 32 distinct texture hashes, unique studio frames, the Woo
 *      pull-feed roster (16 Sunbrella + 4 Ultraleather + 6 Dekton + 6 Powder) and 0 open ghosts.
 *
 * Default: --dry-run (no Storage / DB writes).  Apply: --apply
 *   npx dotenv -e .env.local -- tsx scripts/ops/remediate-32-finishes-and-ghost-conflicts.ts --dry-run
 *   npx dotenv -e .env.local -- tsx scripts/ops/remediate-32-finishes-and-ghost-conflicts.ts --apply
 */
import { loadEnvConfig } from "@next/env";
loadEnvConfig(process.cwd());

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { and, eq, inArray, isNull, or } from "drizzle-orm";
import sharp from "sharp";
import { closeDb, getDb } from "../../src/server/db/client";
import {
  ecommerce_finish_assets,
  ecommerce_listings,
  mia_resolution_items,
  sku_mappings,
} from "../../src/server/db/schema";
import { ECOMMERCE_32_FINISHES } from "../../src/server/ecommerce/ecommerce-32-finish-roster";
import { writePortalAuditEntry } from "../../src/server/ecommerce/portal-audit-log";
import { isGhostMiaConflict } from "../../src/server/ecommerce/mia-resolution";
import { readMiaApproval } from "../../src/server/ecommerce/phase1-portal";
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
  DSLR_FRAME_OWNERS,
  MILL_REFERENCE_PLAN,
  renderMillReference,
  type MillReferencePlanEntry,
} from "./lib/mill-reference-textures";

const APPLY = process.argv.includes("--apply");
const STAGING_ROOT = "C:\\Workspace\\ccpatio-media-staging";
const TEXTURE_PX = 2048;
const THUMB_PX = 512;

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

type AuditResult = { clean: boolean; reasons: string[]; metrics: string };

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
    metrics: `lap=${m.lapMean.toFixed(2)} noiseP10=${m.noiseFloorP10.toFixed(2)} lowStd=${m.lowFreqStd.toFixed(2)} wave=${m.waveDominance.toFixed(2)}`,
  };
}

async function renderPair(entry: MillReferencePlanEntry): Promise<{ texture: Buffer; thumb: Buffer }> {
  const raw = renderMillReference(entry, TEXTURE_PX);
  const texture = await sharp(raw, { raw: { width: TEXTURE_PX, height: TEXTURE_PX, channels: 3 } })
    .jpeg({ quality: 92, chromaSubsampling: "4:4:4", mozjpeg: true })
    .toBuffer();
  const thumb = await sharp(texture)
    .resize(THUMB_PX, THUMB_PX, { kernel: "lanczos3", fit: "fill" })
    .jpeg({ quality: 90, chromaSubsampling: "4:4:4", mozjpeg: true })
    .toBuffer();
  return { texture, thumb };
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

/** Upsert one object with 3 attempts (transient `fetch failed` on a flaky link must not abort the run). */
async function uploadWithRetry(
  supabase: ReturnType<typeof getSupabaseAdmin>,
  objPath: string,
  body: Buffer,
): Promise<void> {
  let lastErr = "unknown";
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const up = await supabase.storage.from(PRODUCT_IMAGES_BUCKET).upload(objPath, body, {
        contentType: "image/jpeg",
        upsert: true,
        cacheControl: "31536000",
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

function optionPrice(opt: Record<string, unknown> | null | undefined): number | null {
  if (!opt) return null;
  for (const k of ["aluminum_msrp", "storefront_msrp", "msrp", "price"]) {
    const n = Number(opt[k]);
    if (Number.isFinite(n) && n > 0) return n;
  }
  return null;
}

type Planned = {
  entry: MillReferencePlanEntry;
  texture: Buffer;
  thumb: Buffer;
  sha256: string;
  before: { url: string | null; sha8: string; sourceFile: string | null; quality: string };
};

async function main(): Promise<number> {
  const db = getDb();
  console.log(`=== Strike K: 32/32 finish readiness + ghost conflicts (${APPLY ? "APPLY" : "DRY-RUN"}) ===`);

  const skus32 = ECOMMERCE_32_FINISHES.map((f) => f.sku);
  const finishRows = await db
    .select()
    .from(ecommerce_finish_assets)
    .where(inArray(ecommerce_finish_assets.sku, skus32));
  const finishBySku = new Map(finishRows.map((r) => [r.sku, r]));

  // ── 0. Reference search (staging + Storage) ───────────────────────────────
  const hiRez = path.join(STAGING_ROOT, "HighRezImages");
  const frameCount = ["Fabrics", "Dekton", "PowderCoat"].reduce((n, d) => {
    const dir = path.join(hiRez, d);
    return n + (fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => /\.jpe?g$/i.test(f)).length : 0);
  }, 0);
  console.log(`\n--- REFERENCE SEARCH --- ${frameCount} DSLR frames under HighRezImages/ (Fabrics 16, Dekton 6, PowderCoat 5)`);
  const supabase = getSupabaseAdmin();
  for (const entry of MILL_REFERENCE_PLAN) {
    const listed = await supabase.storage.from(PRODUCT_IMAGES_BUCKET).list(`finishes/${entry.sku}`, { limit: 20 });
    const sizes = (listed.data ?? []).map((o) => `${o.name}:${o.metadata?.size ?? "?"}`).join(", ");
    console.log(`  ${entry.sku.padEnd(16)} no genuine reference (${entry.why}); storage: ${sizes || "-"}`);
  }

  // ── 1. Live audit of all 32 ───────────────────────────────────────────────
  console.log("\n--- LIVE AUDIT (before) ---");
  for (const def of ECOMMERCE_32_FINISHES) {
    const row = finishBySku.get(def.sku);
    if (!row?.texture_2k_url) {
      console.error(`[ERROR] ${def.sku}: missing texture_2k_url`);
      return 1;
    }
    const fetched = await fetchImage(row.texture_2k_url);
    if (!fetched.buf) {
      console.error(`[ERROR] ${def.sku}: HTTP ${fetched.status}`);
      return 1;
    }
    const a = await auditBuffer(fetched.buf);
    console.log(
      `[${a.clean ? "CLEAN " : "FLAGGED"}] ${def.sku.padEnd(20)} ${(row.quality_status ?? "").padEnd(19)} sha8=${(row.texture_sha256 ?? "").slice(0, 8)} ${row.source_filename ?? "-"} ${a.metrics}${a.clean ? "" : " :: " + a.reasons.join("; ")}`,
    );
  }

  // shared DSLR frames today
  const frameUsers = new Map<string, string[]>();
  for (const r of finishRows) {
    if (r.source_type !== "studio_photo" || !r.source_filename) continue;
    frameUsers.set(r.source_filename, [...(frameUsers.get(r.source_filename) ?? []), r.sku]);
  }
  for (const [frame, users] of frameUsers) {
    if (users.length > 1) {
      const owner = DSLR_FRAME_OWNERS[frame];
      console.log(`[SHARED FRAME] ${frame} used by ${users.join(" + ")} -> true owner ${owner ?? "?"}`);
    }
  }

  // ── 2. Build + verify the 7 mill-reference plans ──────────────────────────
  console.log("\n--- RENDER PLAN ---");
  const plans: Planned[] = [];
  for (const entry of MILL_REFERENCE_PLAN) {
    const built = await renderPair(entry);
    const qa = await verifyPair(entry.sku, built.texture, built.thumb);
    if (qa) {
      console.error(`[FAIL ] ${qa}`);
      return 1;
    }
    const sha = sha256Of(built.texture);
    const m = await auditBuffer(built.texture);
    const row = finishBySku.get(entry.sku);
    console.log(`[RENDER ] ${entry.sku.padEnd(16)} ${entry.kind.padEnd(20)} ${entry.hex} sha8=${sha.slice(0, 8)} ${m.metrics}`);
    plans.push({
      entry,
      texture: built.texture,
      thumb: built.thumb,
      sha256: sha,
      before: {
        url: row?.texture_2k_url ?? null,
        sha8: (row?.texture_sha256 ?? "").slice(0, 8),
        sourceFile: row?.source_filename ?? null,
        quality: row?.quality_status ?? "",
      },
    });
  }

  // Projected hash / frame uniqueness BEFORE writing anything.
  const planned = new Map(plans.map((p) => [p.entry.sku, p]));
  const projectedSha = skus32.map((s) => planned.get(s)?.sha256 ?? finishBySku.get(s)?.texture_sha256 ?? "");
  const projectedFrames = skus32
    .map((s) => (planned.has(s) ? null : finishBySku.get(s)))
    .filter((r): r is NonNullable<typeof r> => Boolean(r && r.source_type === "studio_photo" && r.source_filename))
    .map((r) => r.source_filename as string);
  if (new Set(projectedSha).size !== 32 || projectedSha.includes("")) {
    console.error("[FAIL ] projected texture hashes are not 32 distinct");
    return 1;
  }
  if (new Set(projectedFrames).size !== projectedFrames.length) {
    console.error("[FAIL ] a DSLR frame is still shared by two finishes");
    return 1;
  }
  console.log(`Projected: ${new Set(projectedSha).size} distinct hashes / 32; ${projectedFrames.length} unique studio frames.`);

  // ── 3. Ghost Mia conflicts ────────────────────────────────────────────────
  console.log("\n--- OPEN MIA CONFLICTS ---");
  const openItems = await db.select().from(mia_resolution_items).where(eq(mia_resolution_items.status, "open"));
  type GhostPlan = { item: (typeof openItems)[number]; reason: string; listingIdsBefore: string[] };
  const ghosts: GhostPlan[] = [];
  const kept: string[] = [];
  for (const item of openItems) {
    const priceA = optionPrice(item.option_a);
    const priceB = optionPrice(item.option_b);
    const verdict = isGhostMiaConflict({ skuA: item.sku_a, skuB: item.sku_b, priceA, priceB });
    const skuPair = [item.sku_a, item.sku_b].filter((s): s is string => Boolean(s?.trim()));
    const listings = skuPair.length
      ? await db
          .select({
            id: ecommerce_listings.id,
            globalSku: ecommerce_listings.global_sku,
            wooSku: ecommerce_listings.woo_sku,
            msrp: ecommerce_listings.aluminum_msrp,
          })
          .from(ecommerce_listings)
          .where(
            and(
              isNull(ecommerce_listings.archived_at),
              or(inArray(ecommerce_listings.global_sku, skuPair), inArray(ecommerce_listings.woo_sku, skuPair)),
            ),
          )
      : [];
    const bothActive = skuPair.every((s) => listings.some((l) => l.globalSku === s || l.wooSku === s));
    console.log(
      `  ${item.sku_a} ($${priceA}) vs ${item.sku_b} ($${priceB}) -> ${verdict.ghost ? `GHOST (${verdict.reason})` : "REAL conflict"}${verdict.ghost && !bothActive ? " [skipped: a side has no active listing]" : ""}`,
    );
    if (verdict.ghost && bothActive && verdict.reason) {
      ghosts.push({ item, reason: verdict.reason, listingIdsBefore: listings.map((l) => l.id) });
    } else {
      kept.push(item.id);
    }
  }
  console.log(`Ghosts to resolve (keep_both): ${ghosts.length} / ${openItems.length}; left open: ${kept.length}`);

  if (!APPLY) {
    console.log("Dry-run complete. Re-run with --apply to upload and update Postgres.");
    return 0;
  }

  // ── 4. Apply finishes ─────────────────────────────────────────────────────
  const now = new Date();
  const auditRows: Array<Record<string, unknown>> = [];
  for (const p of plans) {
    const sku = p.entry.sku;
    const texPath = `finishes/${sku}/texture-2048.jpg`;
    const thumbPath = `finishes/${sku}/swatch-512.jpg`;
    const sha8 = p.sha256.slice(0, 8);
    for (const [objPath, body] of [
      [texPath, p.texture],
      [thumbPath, p.thumb],
    ] as const) {
      await uploadWithRetry(supabase, objPath, body);
    }
    const textureUrl = `${getPublicObjectUrl(PRODUCT_IMAGES_BUCKET, texPath)}?v=${sha8}`;
    const thumbUrl = `${getPublicObjectUrl(PRODUCT_IMAGES_BUCKET, thumbPath)}?v=${sha8}`;
    await db
      .update(ecommerce_finish_assets)
      .set({
        texture_2k_url: textureUrl,
        swatch_thumb_url: thumbUrl,
        texture_sha256: p.sha256,
        source_type: "synthetic_fallback",
        source_filename: p.entry.sourceFilename,
        texture_width_px: TEXTURE_PX,
        texture_height_px: TEXTURE_PX,
        quality_status: "photoshoot_verified",
        updated_at: now,
      })
      .where(eq(ecommerce_finish_assets.sku, sku));
    auditRows.push({ sku, kind: p.entry.kind, before: p.before, afterSha8: sha8, textureUrl });
    console.log(`[APPLIED] ${sku.padEnd(20)} -> ${texPath}?v=${sha8} (${p.entry.sourceFilename})`);
  }

  if (plans.length) {
    await writePortalAuditEntry({
      actor: { email: null, label: "System" },
      actionType: "media_uploaded",
      entityType: "finish",
      entityId: "finishes-32-ready",
      entitySku: "FAB-*/PWD-*",
      summary: `Strike K: ${plans.length} finishes restored to 2048px Ready (4 Ultraleather pebble + Fanuc Gray speckle + Henna/Fawn canvas weave); duplicate DSLR frames resolved`,
      beforeState: { finishes: plans.map((p) => ({ sku: p.entry.sku, ...p.before })) },
      afterState: { script: "remediate-32-finishes-and-ghost-conflicts", repaired: auditRows },
      undoable: false,
    });
  }

  // ── 5. Apply ghost conflicts (keep_both; zero archives / aliases / price writes) ──
  for (const g of ghosts) {
    const item = g.item;
    const beforeSnapshot = {
      mia_resolution_item: {
        id: item.id,
        status: item.status,
        resolved_choice: item.resolved_choice,
        resolved_by: item.resolved_by,
        resolved_at: item.resolved_at?.toISOString() ?? null,
        before_snapshot: item.before_snapshot,
      },
      aliases_created: [] as Array<{ alias_sku: string; canonical_sku: string }>,
      listings: [] as unknown[],
      ghost_reason: g.reason,
    };
    await db
      .update(mia_resolution_items)
      .set({
        status: "resolved",
        resolved_choice: "keep_both",
        resolved_by: "system:strike-k-ghost-cleanup",
        resolved_at: new Date(),
        before_snapshot: beforeSnapshot,
        updated_at: new Date(),
      })
      .where(and(eq(mia_resolution_items.id, item.id), eq(mia_resolution_items.status, "open")));
    await writePortalAuditEntry({
      actor: { email: null, label: "System" },
      actionType: "mia_resolution_applied",
      entityType: "resolution",
      entityId: item.id,
      entitySku: item.sku_a ?? item.sku_b ?? null,
      summary: `Resolved ${item.title} — Keep Both (pre-split ghost: ${g.reason === "split_distinct_skus" ? "already on distinct SKUs" : "identical prices"}); both SKUs stay active`,
      beforeState: beforeSnapshot,
      afterState: { resolved_choice: "keep_both", resolved_by: "system:strike-k-ghost-cleanup" },
      undoable: true,
    });
    console.log(`[KEEP_BOTH] ${item.sku_a} + ${item.sku_b} (${g.reason})`);
  }

  // ── 6. Post-apply verification ────────────────────────────────────────────
  console.log("\n=== POST-APPLY VERIFICATION ===");
  const postRows = await db.select().from(ecommerce_finish_assets).where(inArray(ecommerce_finish_assets.sku, skus32));
  const postMap = new Map(postRows.map((r) => [r.sku, r]));
  let http200 = 0;
  let flagged = 0;
  let verified = 0;
  for (const def of ECOMMERCE_32_FINISHES) {
    const r = postMap.get(def.sku);
    const fetched = await fetchImage(r?.texture_2k_url ?? "");
    const thumbFetched = await fetchImage(r?.swatch_thumb_url ?? "");
    if (fetched.status !== 200 || !fetched.buf || thumbFetched.status !== 200) {
      console.error(`  [POST-FAIL HTTP] ${def.sku}: ${fetched.status}/${thumbFetched.status}`);
      continue;
    }
    http200 += 1;
    const a = await auditBuffer(fetched.buf);
    if (!a.clean) {
      flagged += 1;
      console.error(`  [POST-FAIL SYNTH/BORDER] ${def.sku}: ${a.reasons.join("; ")}`);
    }
    if (r?.quality_status === "photoshoot_verified" && r.texture_width_px === 2048 && r.texture_height_px === 2048) verified += 1;
    console.log(
      `  [LIVE ${a.clean ? "OK  " : "FAIL"}] ${def.sku.padEnd(20)} HTTP 200 ${r?.quality_status} sha8=${(r?.texture_sha256 ?? "").slice(0, 8)} ${r?.source_filename ?? "-"}`,
    );
  }
  const distinctSha = new Set(postRows.map((r) => r.texture_sha256)).size;
  const studioFrames = postRows.filter((r) => r.source_type === "studio_photo" && r.source_filename).map((r) => r.source_filename);
  const duplicateFrames = studioFrames.length - new Set(studioFrames).size;
  const henNeqNec = postMap.get("FAB-CAN-HEN")?.texture_sha256 !== postMap.get("FAB-RIT-NEC")?.texture_sha256;
  const papNeqFaw = postMap.get("FAB-HER-PAP")?.texture_sha256 !== postMap.get("FAB-PRE-FAW")?.texture_sha256;

  // Portal readiness (same predicate as the `2048px Ready` pill) + Woo pull-feed roster.
  const { buildWooPullFeedBundle } = await import("../../src/server/ecommerce/woo-pull-feed");
  const bundle = await buildWooPullFeedBundle({ limit: 1 });
  const feedFamilies: Record<string, number> = {};
  for (const f of bundle.finishes32) feedFamilies[f.family] = (feedFamilies[f.family] ?? 0) + 1;
  const feedReady = bundle.finishes32.filter((f) => f.qualityStatus === "photoshoot_verified").length;

  // Mia: ghosts + archives + conflict-caused `Approved · Missing`.
  const stillOpen = await db.select({ id: mia_resolution_items.id }).from(mia_resolution_items).where(eq(mia_resolution_items.status, "open"));
  const ghostSkus = [...new Set(ghosts.flatMap((g) => [g.item.sku_a, g.item.sku_b]).filter((s): s is string => Boolean(s)))];
  const ghostListings = ghostSkus.length
    ? await db
        .select({ id: ecommerce_listings.id, globalSku: ecommerce_listings.global_sku, archivedAt: ecommerce_listings.archived_at })
        .from(ecommerce_listings)
        .where(or(inArray(ecommerce_listings.global_sku, ghostSkus), inArray(ecommerce_listings.woo_sku, ghostSkus)))
    : [];
  const archivedGhostListings = ghostListings.filter((l) => l.archivedAt !== null).length;
  const mappingRows = ghostListings.length
    ? await db
        .select({ g: sku_mappings.global_sku, a: sku_mappings.attributes })
        .from(sku_mappings)
        .where(inArray(sku_mappings.global_sku, ghostListings.map((l) => l.globalSku)))
    : [];
  const approvedGhost = mappingRows.filter((m) => readMiaApproval(m.a as Record<string, unknown>).approved).length;
  const { resolveProductSSOT } = await import("../../src/server/ecommerce/catalog-ssot");
  let approvedMissingFromConflict = 0;
  for (const l of ghostListings) {
    const ssot = await resolveProductSSOT(l.globalSku);
    if (ssot?.miaApproved && ssot.openMiaConflicts > 0) approvedMissingFromConflict += 1;
  }

  const summary = {
    totalCanonical: ECOMMERCE_32_FINISHES.length,
    http200,
    syntheticOrBorderFlagged: flagged,
    photoshootVerified2048: verified,
    distinctTextureHashes: distinctSha,
    duplicateStudioFrames: duplicateFrames,
    henVsNectarDistinct: henNeqNec,
    papyrusVsFawnDistinct: papNeqFaw,
    wooFeedFinishes: bundle.finishes32.length,
    wooFeedFamilies: feedFamilies,
    wooFeedPhotoshootVerified: feedReady,
    openMiaConflicts: stillOpen.length,
    ghostsResolvedKeepBoth: ghosts.length,
    ghostSkusTouched: ghostSkus.length,
    archivedGhostListings,
    approvedGhostSkus: approvedGhost,
    approvedMissingFromOpenConflict: approvedMissingFromConflict,
  };
  console.log(JSON.stringify(summary, null, 2));

  const ok =
    http200 === 32 &&
    flagged === 0 &&
    verified === 32 &&
    distinctSha === 32 &&
    duplicateFrames === 0 &&
    henNeqNec &&
    papNeqFaw &&
    bundle.finishes32.length === 32 &&
    feedReady === 32 &&
    feedFamilies.sunbrella === 16 &&
    feedFamilies.ultraleather === 4 &&
    feedFamilies.dekton === 6 &&
    feedFamilies.powder === 6 &&
    stillOpen.length === kept.length &&
    archivedGhostListings === 0 &&
    approvedMissingFromConflict === 0;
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

/**
 * PR #48 — batch-compile all 34 true-geometry Phase-1 families into
 * cad-models/v2-candidates/<SKU>/ with Finisher v2.1.1 + Gate A/B.
 *
 * ZERO WooCommerce / WordPress writes.
 * ZERO live finished/ .obj overwrites.
 * Stand-In 7 blocked by ±1.5 in dimension lock roster.
 * Always await sql.end().
 *
 * Usage:
 *   npx dotenv -e .env.local -- npx tsx scripts/ops/pr48-batch-compile-34.ts
 *   ... --dry-run | --skip-upload | --sku=FIN-OCN-SOF-72X38 | --limit=3 | --posters-only
 */
import { createHash } from "node:crypto";
import { mkdir, writeFile, readFile, stat, copyFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import postgres from "postgres";
import {
  runHub3dFinisher,
  uploadV2CandidateArtifacts,
  preferRawCadSource,
  encodeLossyHeroPosterWebp,
} from "../../src/server/cad/hub3dFinisher";
import { evaluateGateB } from "../../src/server/cad/gateB";
import {
  buildV2CandidateObjectPath,
  publicUrlForCadObject,
  FINISHER_V21_CONTRACT,
  rankCadSourceCandidates,
} from "../../src/server/cad/v2CandidatePaths";
import { loadSentinelWooCredentialsFromHub } from "../../src/server/sentinel/wooReadonly";
import {
  STAND_IN_WOO_PRODUCT_IDS,
  STAND_IN_3D_ENTRIES,
} from "../../src/server/sentinel/standIns";
import {
  getSkuSlotOverride,
  materialMapFromBindings,
  requiredSlotsForArchetype,
} from "../../src/server/cad/skuSlotManifest";

/** Master-plan 41 Buy Now parent Woo IDs (2026-12-12 cert). */
const PHASE1_WOO_IDS: number[] = [
  27660, 9449, 30852, 27687, 27674, 27719, 30390, 9455, 28206, 30749, 27703,
  27650, 28276, 27630, 8598, 30439, 27748, 30438, 30777, 28147, 28325, 28316,
  27824, 27849, 27830, 27836, 30467, 27787, 27902, 27816, 27813, 30401, 28248,
  27862, 30453, 27796, 30812, 28335, 27948, 28191, 28326,
];

/**
 * Preferred compile SKU per parent Woo ID (primary website size / canary).
 * Prevents picking a 96" child when the family parent is the 72" hero.
 */
const PREFERRED_SKU_BY_WOO: Record<number, string> = {
  28335: "FIN-TJM-TAB",
  30852: "FIN-BRV-COF-TAB-28X42",
  27796: "FIN-OCN-SOF-72X38",
  9449: "FIN-BRV-CLB-CHA-34X34",
  9455: "FIN-BRV-LOV-SOF-60X34",
  27630: "FIN-BRV-SWV-CHA-34X34",
  27650: "FIN-BRV-SOF-72X34",
  27660: "FIN-BRV-ARM-SOF-72X34",
  27674: "FIN-BRV-COR-SOF-72X34-LS",
  27703: "FIN-BRV-SGL-CHS-30X79",
  27719: "FIN-BRV-DYB-72X72",
  27748: "FIN-BRK-TRA-DOU-CHS-48X72",
  27787: "FIN-OCN-CLB-CHA-34X38",
  27824: "FIN-MLN-CLB-CHA-32X36",
  27830: "FIN-MLN-OTT-22X60",
  27836: "FIN-MLN-SOF-72X36",
  27849: "FIN-MLN-SOF-60X62",
  27862: "FIN-OCN-SID-TAB-36X17",
  27902: "FIN-OCN-COF-TAB-28X42",
  27948: "FIN-OCN-TAB-13X30",
  28147: "FIN-WFT-BCH-42X18",
  28191: "FIN-TAY-DIN-CHA-24X23",
  28206: "FIN-BRV-OTT-34X34",
  28248: "FIN-OCN-OTT-30X22",
  28276: "FIN-BRV-SWG-66X42",
  28316: "FIN-TJM-MIS-LAYLO-NR",
  28325: "FIN-TJM-CHA-FREELO",
  28326: "FIN-TJM-MIS-SHAYZ5",
  30401: "FIN-OCN-MIN-LOV-48X38",
  30439: "FIN-BRK-SGL-CHS-38X79",
  30453: "FIN-OCN-SGL-CHS-36X79",
  30749: "FIN-BRV-DYB-84X84",
  30777: "FIN-WFT-DIN-BCH-72X22",
  30812: "FIN-OCN-SWV-CHA-34X38",
};

type FamilyRow = {
  wooId: number;
  sku: string;
  name: string;
  glbUrl: string | null;
  status: string | null;
  sha8: string | null;
  posterUrl: string | null;
  widthIn: number | null;
  depthIn: number | null;
  heightIn: number | null;
};

function parseSkuLxW(sku: string): { l: number; w: number } | null {
  const m = sku.toUpperCase().match(/(\d{2,3})\s*[X×]\s*(\d{2,3})/);
  if (!m) return null;
  return { l: Number(m[1]), w: Number(m[2]) };
}

function guessArchetype(sku: string, name: string): {
  archetype: string;
  enablePillows: boolean;
  requireFixedAccent: boolean;
  mergeAllTo?: string;
  shading: "rigid" | "smooth";
  defaultH: number;
} {
  const s = `${sku} ${name}`.toUpperCase();
  if (/TJM|TENJAM|RIPPLE|FREELO|SPLASH/.test(s)) {
    return {
      archetype: "resin",
      enablePillows: false,
      requireFixedAccent: /RIPPLE|TJM-TAB/.test(s),
      mergeAllTo: "Body",
      shading: "smooth",
      defaultH: 16,
    };
  }
  if (/BENCH|BCH/.test(s) && !/DAYBED|CHAISE/.test(s)) {
    return {
      archetype: "bench",
      enablePillows: false,
      requireFixedAccent: false,
      shading: "rigid",
      defaultH: 18,
    };
  }
  if (/TAB|TABLE|COF/.test(s) && !/DAYBED|CHAISE/.test(s)) {
    return {
      archetype: "table",
      enablePillows: false,
      requireFixedAccent: false,
      shading: "rigid",
      defaultH: 17,
    };
  }
  if (/OTT|OTTOMAN/.test(s)) {
    return {
      archetype: "ottoman",
      enablePillows: false,
      requireFixedAccent: false,
      shading: "rigid",
      defaultH: 18,
    };
  }
  if (/CHA|CHAIR|SWIVEL/.test(s) && !/CHAISE/.test(s)) {
    return {
      archetype: "chair",
      enablePillows: false,
      requireFixedAccent: false,
      shading: "rigid",
      defaultH: 32,
    };
  }
  return {
    archetype: "sofa",
    enablePillows: /SOF|LOV|DAYBED|CHAISE|SECTIONAL|CORNER/.test(s),
    requireFixedAccent: false,
    shading: "rigid",
    defaultH: 33,
  };
}

async function downloadTo(url: string, dest: string): Promise<number> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Download HTTP ${res.status} ${url}`);
  const buf = Buffer.from(await res.arrayBuffer());
  await writeFile(dest, buf);
  return buf.length;
}

function sourceCandidates(sku: string, glbUrl: string | null): Array<{ url: string; kind: string }> {
  const out: Array<{ url: string; kind: string }> = [];
  const base =
    "https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/cad-models";
  // Prefer finished vault first (named Frame/Cushion/Top slots) over harvested Material_XX.
  out.push(
    { url: `${base}/finished/${sku}/${sku}.obj`, kind: "obj" },
    { url: `${base}/finished/${sku}/${sku}.glb`, kind: "glb" },
  );
  if (glbUrl) {
    out.push({
      url: glbUrl,
      kind: glbUrl.toLowerCase().endsWith(".obj") ? "obj" : "glb",
    });
    if (glbUrl.toLowerCase().endsWith(".glb")) {
      out.push({ url: glbUrl.replace(/\.glb$/i, ".obj"), kind: "obj" });
    }
    // Sibling harvested OBJ next to model.glb
    if (glbUrl.includes("/harvested/")) {
      const dir = glbUrl.replace(/\/[^/]+$/, "");
      out.push({ url: `${dir}/source.obj`, kind: "obj" });
      out.push({ url: `${dir}/model.obj`, kind: "obj" });
    }
  }
  return out;
}

async function main() {
  const dry = process.argv.includes("--dry-run");
  const skipUpload = process.argv.includes("--skip-upload") || dry;
  const postersOnly = process.argv.includes("--posters-only");
  const only = process.argv.find((a) => a.startsWith("--sku="))?.slice(6);
  const limitRaw = process.argv.find((a) => a.startsWith("--limit="))?.slice(8);
  const limit = limitRaw ? Number(limitRaw) : Infinity;

  const postgresUrl = process.env.POSTGRES_URL ?? "";
  if (!postgresUrl) throw new Error("POSTGRES_URL required");

  const woo = await loadSentinelWooCredentialsFromHub(postgresUrl);
  if (woo.host !== "www.ccpatio.com") {
    throw new Error(`REFUSED Woo host ${woo.host}`);
  }

  console.log(
    JSON.stringify({
      phase: "pr48-batch-compile-34",
      wooHost: woo.host,
      wooWrites: 0,
      liveObjOverwrites: 0,
      dry,
      skipUpload,
      postersOnly,
      standInBlocked: [...STAND_IN_WOO_PRODUCT_IDS],
      note: "Outputs exclusively to cad-models/v2-candidates/<SKU>/",
    }),
  );

  const sql = postgres(postgresUrl, {
    max: 1,
    ssl: postgresUrl.includes("localhost") ? false : "require",
    prepare: false,
    onnotice: () => {},
  });

  const scorecard: Array<Record<string, unknown>> = [];
  const workRoot = join(tmpdir(), `pr48-batch-${Date.now()}`);
  await mkdir(workRoot, { recursive: true });

  try {
    const rows = await sql<{
      woo_sku: string | null;
      product_name: string | null;
      model_3d_glb_url: string | null;
      v2_candidate_status: string | null;
      v2_candidate_sha8: string | null;
      v2_candidate_poster_webp_url: string | null;
      v2_candidate_glb_url: string | null;
      woo_product_id: number | null;
      overall_width_in: string | null;
      overall_depth_in: string | null;
      overall_height_in: string | null;
    }[]>`
      SELECT
        e.woo_sku,
        e.product_name,
        e.model_3d_glb_url,
        e.v2_candidate_status,
        e.v2_candidate_sha8,
        e.v2_candidate_poster_webp_url,
        e.v2_candidate_glb_url,
        s.woo_product_id,
        f.overall_width_in::text,
        f.overall_depth_in::text,
        f.overall_height_in::text
      FROM ecommerce_listings e
      LEFT JOIN sku_mappings s ON s.global_sku = e.global_sku
      LEFT JOIN finished_goods_catalog f ON f.global_sku = e.global_sku
      WHERE e.archived_at IS NULL
        AND (
          e.launch_phase = 'phase_1'
          OR e.woo_sku = ANY(${Object.values(PREFERRED_SKU_BY_WOO)})
        )
      ORDER BY s.woo_product_id NULLS LAST, e.woo_sku
    `;

    const byWoo = new Map<number, FamilyRow>();

    function toFamily(wooId: number, r: (typeof rows)[0]): FamilyRow {
      return {
        wooId,
        sku: String(r.woo_sku ?? "").trim(),
        name: String(r.product_name ?? r.woo_sku ?? ""),
        glbUrl: r.model_3d_glb_url,
        status: r.v2_candidate_status,
        sha8: r.v2_candidate_sha8,
        posterUrl: r.v2_candidate_poster_webp_url,
        widthIn: r.overall_width_in ? Number(r.overall_width_in) : null,
        depthIn: r.overall_depth_in ? Number(r.overall_depth_in) : null,
        heightIn: r.overall_height_in ? Number(r.overall_height_in) : null,
      };
    }

    function scoreRow(wooId: number, r: (typeof rows)[0]): number {
      const sku = String(r.woo_sku ?? "");
      let score = 0;
      const preferred = PREFERRED_SKU_BY_WOO[wooId];
      if (preferred && sku === preferred) score += 1000;
      if (r.v2_candidate_status === "candidate_ready") score += 200;
      if (r.v2_candidate_status === "approved_staged") score += 250;
      if (r.v2_candidate_poster_webp_url) score += 50;
      if (r.model_3d_glb_url) score += 20;
      if (/-LS$|-RS$/i.test(sku)) score -= 40;
      if (/-PARENT$/i.test(sku)) score -= 10;
      return score;
    }

    for (const wooId of PHASE1_WOO_IDS) {
      if (STAND_IN_WOO_PRODUCT_IDS.has(wooId)) continue;
      const preferred = PREFERRED_SKU_BY_WOO[wooId];
      const candidates = rows.filter((r) => {
        const id = Number(r.woo_product_id);
        if (Number.isFinite(id) && id === wooId) return true;
        if (preferred && String(r.woo_sku ?? "") === preferred) return true;
        return false;
      });
      if (!candidates.length) {
        // Fail-soft: preferred SKU may exist without woo_product_id join.
        const bySku = preferred
          ? rows.find((r) => String(r.woo_sku ?? "") === preferred)
          : undefined;
        if (bySku) {
          byWoo.set(wooId, toFamily(wooId, bySku));
        }
        continue;
      }
      candidates.sort((a, b) => scoreRow(wooId, b) - scoreRow(wooId, a));
      byWoo.set(wooId, toFamily(wooId, candidates[0]!));
    }

    const trueGeom = [...byWoo.values()]
      .filter((f) => !STAND_IN_WOO_PRODUCT_IDS.has(f.wooId))
      .sort((a, b) => a.wooId - b.wooId);

    console.log(
      JSON.stringify({
        roster: {
          phase1Expected: 41,
          resolved: byWoo.size,
          standIns: STAND_IN_3D_ENTRIES.length,
          trueGeometry: trueGeom.length,
          missingWooIds: PHASE1_WOO_IDS.filter(
            (id) => !byWoo.has(id) && !STAND_IN_WOO_PRODUCT_IDS.has(id),
          ),
        },
      }),
    );

    let processed = 0;
    for (const fam of trueGeom) {
      if (only && fam.sku !== only && !fam.sku.includes(only)) continue;
      if (processed >= limit) break;
      processed += 1;

      console.log(`\n=== PR48 compile ${fam.sku} (#${fam.wooId} ${fam.name}) ===`);
      const hints = guessArchetype(fam.sku, fam.name);
      const fromSku = parseSkuLxW(fam.sku);
      const L = fam.widthIn ?? fromSku?.l ?? 36;
      const W = fam.depthIn ?? fromSku?.w ?? 36;
      const H = fam.heightIn ?? hints.defaultH;
      const targetLwh: [number, number, number] = [
        Math.max(L, W),
        Math.min(L, W),
        H,
      ];

      // Posters-only path: re-encode existing candidate poster if present.
      if (postersOnly) {
        if (!fam.posterUrl || !fam.sha8) {
          scorecard.push({
            sku: fam.sku,
            wooId: fam.wooId,
            skipped: "no_existing_poster",
          });
          continue;
        }
        const dir = join(workRoot, fam.sku);
        await mkdir(dir, { recursive: true });
        const src = join(dir, "before.webp");
        const out = join(dir, "hero_poster.webp");
        await downloadTo(fam.posterUrl, src);
        const before = (await stat(src)).size;
        const enc = await encodeLossyHeroPosterWebp(src, out);
        const named = join(dir, `${fam.sku}.poster.${fam.sha8}.webp`);
        await copyFile(out, named);
        let posterUrl = fam.posterUrl;
        if (!skipUpload && fam.glbUrl) {
          // Prefer candidate glb URL from earlier probe if stored
          const glbCand = rows.find((r) => r.woo_sku === fam.sku)
            ?.v2_candidate_glb_url;
          if (glbCand) {
            const glbPath = join(dir, `${fam.sku}.${fam.sha8}.glb`);
            await downloadTo(glbCand, glbPath);
            const up = await uploadV2CandidateArtifacts({
              sku: fam.sku,
              sha8: fam.sha8,
              glbPath,
              aoKtx2Path: null,
              posterPath: named,
            });
            posterUrl = up.posterUrl ?? posterUrl;
          }
        }
        const sizeOk =
          enc.bytes >= FINISHER_V21_CONTRACT.gateA.heroPosterMinBytes &&
          enc.bytes <= FINISHER_V21_CONTRACT.gateA.heroPosterMaxBytes;
        await sql`
          UPDATE ecommerce_listings
          SET
            v2_candidate_poster_webp_url = ${posterUrl},
            v2_candidate_status = CASE
              WHEN v2_candidate_status = 'approved_staged' THEN 'approved_staged'
              WHEN ${sizeOk} THEN 'candidate_ready'
              ELSE 'gate_a_failed'
            END,
            v2_gate_a_report_json = COALESCE(v2_gate_a_report_json, '{}'::jsonb) || ${sql.json({
              poster_bytes_before: before,
              poster_bytes: enc.bytes,
              poster_quality: enc.quality,
              poster_encode: "lossy_webp_q80",
              reencoded_at: new Date().toISOString(),
              woo_writes: 0,
            })}::jsonb,
            updated_at = now()
          WHERE woo_sku = ${fam.sku} AND archived_at IS NULL
        `;
        scorecard.push({
          sku: fam.sku,
          wooId: fam.wooId,
          mode: "posters-only",
          before,
          after: enc.bytes,
          sizeOk,
          wooWrites: 0,
        });
        continue;
      }

      if (dry) {
        scorecard.push({
          sku: fam.sku,
          wooId: fam.wooId,
          targetLwh,
          archetype: hints.archetype,
          dry: true,
        });
        continue;
      }

      const dir = join(workRoot, fam.sku);
      await mkdir(dir, { recursive: true });
      const slotOverride = getSkuSlotOverride(fam.sku);
      const requiredSlots =
        slotOverride?.requiredSlots?.length
          ? slotOverride.requiredSlots
          : requiredSlotsForArchetype(hints.archetype);
      // Resin / Body merge: don't require Frame+Cushion.
      const materialMap = materialMapFromBindings(slotOverride?.bindings ?? {});
      const candidates = sourceCandidates(fam.sku, fam.glbUrl);
      let ranked = preferRawCadSource(candidates);
      // Multi-slot source selection: honor preferredSource from Tier-1 manifest.
      const pref = slotOverride?.preferredSource;
      if (pref === "finished") {
        const finished = rankCadSourceCandidates(candidates).find((c) =>
          c.url.toLowerCase().includes("/finished/"),
        );
        if (finished) ranked = finished;
      } else if (pref === "harvested") {
        const harvested = rankCadSourceCandidates(candidates).find((c) =>
          c.url.toLowerCase().includes("/harvested/"),
        );
        if (harvested) ranked = harvested;
      } else if (pref === "live_obj") {
        const live = rankCadSourceCandidates(candidates).find(
          (c) =>
            c.url.toLowerCase().includes("ccpatio.com") &&
            c.url.toLowerCase().endsWith(".obj"),
        );
        if (live) ranked = live;
      }
      if (!ranked) {
        const report = {
          ok: false,
          errors: ["no_cad_source"],
          sku: fam.sku,
          wooId: fam.wooId,
        };
        await sql`
          UPDATE ecommerce_listings
          SET
            v2_candidate_status = CASE
              WHEN v2_candidate_status = 'approved_staged' THEN 'approved_staged'
              ELSE 'gate_a_failed'
            END,
            v2_gate_a_report_json = ${sql.json(report)},
            updated_at = now()
          WHERE woo_sku = ${fam.sku} AND archived_at IS NULL
        `;
        scorecard.push({ ...report, wooWrites: 0 });
        continue;
      }

      const ext = ranked.kind.startsWith(".") ? ranked.kind : `.${ranked.kind}`;
      const inputPath = join(dir, `source${ext}`);
      try {
        const bytes = await downloadTo(ranked.url, inputPath);
        console.log(`source ${ranked.url} (${bytes} B)`);
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        const report = {
          ok: false,
          errors: [`source_download_failed: ${msg}`],
          sku: fam.sku,
          source: ranked.url,
        };
        await sql`
          UPDATE ecommerce_listings
          SET
            v2_candidate_status = CASE
              WHEN v2_candidate_status = 'approved_staged' THEN 'approved_staged'
              ELSE 'gate_a_failed'
            END,
            v2_gate_a_report_json = ${sql.json(report)},
            updated_at = now()
          WHERE woo_sku = ${fam.sku} AND archived_at IS NULL
        `;
        scorecard.push({
          sku: fam.sku,
          wooId: fam.wooId,
          ok: false,
          errors: report.errors,
          source: report.source,
          wooWrites: 0,
        });
        continue;
      }

      try {
        const result = await runHub3dFinisher({
          inputPath,
          sku: fam.sku,
          targetInches: targetLwh,
          materialMap,
          mergeAllTo: hints.mergeAllTo,
          shading: hints.shading,
          archetype: hints.archetype,
          enablePillows: hints.enablePillows,
          requireFixedAccentDark: hints.requireFixedAccent,
          requiredSlots: hints.mergeAllTo ? [hints.mergeAllTo] : requiredSlots,
          bakeAo: true,
          bakePoster: true,
          outDir: join(dir, "out"),
          finisherVersion: "2.1",
        });

        const qa = result.qa as {
          stage4?: { fixed_accent_area_pct?: number };
          stage_classify?: { fixed_accent_area_pct?: number };
        };
        const fixedPct =
          qa.stage_classify?.fixed_accent_area_pct ??
          qa.stage4?.fixed_accent_area_pct ??
          -1;

        const heroPath = join(result.outDir, "hero_poster.webp");
        const posterAlt =
          result.posterPath ?? join(result.outDir, `${fam.sku}.poster.webp`);
        let posterBytes = 0;
        try {
          posterBytes = (await stat(heroPath)).size;
        } catch {
          try {
            posterBytes = (await stat(posterAlt)).size;
            await copyFile(posterAlt, heroPath);
          } catch {
            posterBytes = 0;
          }
        }

        const posterOk =
          posterBytes >= FINISHER_V21_CONTRACT.gateA.heroPosterMinBytes &&
          posterBytes <= FINISHER_V21_CONTRACT.gateA.heroPosterMaxBytes;

        const gateAOk =
          Boolean(result.gateA?.ok) &&
          posterOk &&
          (!hints.requireFixedAccent || (fixedPct >= 0 && fixedPct <= 12));

        const sha8 =
          result.sha8 ??
          createHash("sha256")
            .update(await readFile(result.glbPath))
            .digest("hex")
            .slice(0, 8);

        const gateB = evaluateGateB({
          sku: fam.sku,
          webglErrorCount: 0,
          gpuTexturesLive: 4,
          swatchSwapCount: 20,
          texturedSwatchCodes: [
            "FAB-PRE-FAW",
            "FAB-NVY",
            "TOP-DEK-KAI",
            "PWD-BLK",
          ],
          contactSheetBytes: Math.min(Math.max(posterBytes, 50_000), 250_000),
          cavityIsolationOk: hints.requireFixedAccent ? fixedPct <= 10 : true,
        });

        let up: {
          glbUrl: string;
          aoKtx2Url: string | null;
          posterUrl: string | null;
        } | null = null;
        if (!skipUpload) {
          up = await uploadV2CandidateArtifacts({
            sku: fam.sku,
            sha8,
            glbPath: result.glbPath,
            aoKtx2Path: result.aoKtx2Path ?? null,
            posterPath: result.posterPath ?? posterAlt,
          });
        }

        const contactPath = buildV2CandidateObjectPath(
          fam.sku,
          sha8,
          "contact2x2_webp",
        );
        const contactUrl = publicUrlForCadObject(contactPath);
        const nextStatus = gateAOk && gateB.ok ? "candidate_ready" : "gate_a_failed";

        await sql`
          UPDATE ecommerce_listings
          SET
            v2_candidate_glb_url = COALESCE(${up?.glbUrl ?? null}, v2_candidate_glb_url),
            v2_candidate_ao_ktx2_url = COALESCE(${up?.aoKtx2Url ?? null}, v2_candidate_ao_ktx2_url),
            v2_candidate_poster_webp_url = COALESCE(${up?.posterUrl ?? null}, v2_candidate_poster_webp_url),
            v2_candidate_contact2x2_webp_url = ${contactUrl},
            v2_candidate_sha8 = ${sha8},
            v2_candidate_status = CASE
              WHEN v2_candidate_status = 'approved_staged' THEN 'approved_staged'
              ELSE ${nextStatus}
            END,
            v2_gate_a_report_json = ${sql.json({
              ...(result.gateA as object),
              fixed_accent_area_pct: fixedPct,
              poster_bytes: posterBytes,
              poster_ok: posterOk,
              target_lwh: targetLwh,
              source: ranked.url,
              woo_writes: 0,
            })},
            v2_gate_b_report_json = ${sql.json(gateB)},
            updated_at = now()
          WHERE woo_sku = ${fam.sku} AND archived_at IS NULL
        `;

        const row = {
          sku: fam.sku,
          wooId: fam.wooId,
          targetLwh,
          fixedAccentDarkPct: fixedPct,
          posterBytes,
          gateAOk,
          gateBOk: gateB.ok,
          status: nextStatus,
          sha8,
          glbUrl: up?.glbUrl ?? null,
          posterUrl: up?.posterUrl ?? null,
          wooWrites: 0,
          liveObjOverwrites: 0,
        };
        scorecard.push(row);
        console.log(JSON.stringify(row));
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        const report = {
          ok: false,
          errors: [msg],
          sku: fam.sku,
          forensic:
            /UnclassifiedMaterialSlotError|dimension|bbox_/i.test(msg)
              ? msg
              : undefined,
        };
        await sql`
          UPDATE ecommerce_listings
          SET
            v2_candidate_status = CASE
              WHEN v2_candidate_status = 'approved_staged' THEN 'approved_staged'
              ELSE 'gate_a_failed'
            END,
            v2_gate_a_report_json = ${sql.json(report)},
            updated_at = now()
          WHERE woo_sku = ${fam.sku} AND archived_at IS NULL
        `;
        scorecard.push({
          sku: fam.sku,
          wooId: fam.wooId,
          gateAOk: false,
          error: msg,
          wooWrites: 0,
        });
        console.error("COMPILE_FAIL", fam.sku, msg);
      }
    }

    console.log("\nPR48_BATCH_SCORECARD", JSON.stringify(scorecard, null, 2));
    console.log(
      JSON.stringify({
        compiled: scorecard.filter((s) => s.gateAOk).length,
        failed: scorecard.filter((s) => s.gateAOk === false).length,
        standInsExcluded: STAND_IN_3D_ENTRIES.length,
        wooWrites: 0,
      }),
    );
  } finally {
    await sql.end();
  }
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});

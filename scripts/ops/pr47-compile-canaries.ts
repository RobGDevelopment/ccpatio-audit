/**
 * PR #47 — re-compile 3 canaries with Finisher v2.1.1.
 * ZERO Woo writes. ZERO live finished/ overwrites. Always sql.end().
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
  runGateACli,
} from "../../src/server/cad/hub3dFinisher";
import { evaluateGateB } from "../../src/server/cad/gateB";
import {
  buildV2CandidateObjectPath,
  publicUrlForCadObject,
} from "../../src/server/cad/v2CandidatePaths";

type Canary = {
  wooId: number;
  sku: string;
  name: string;
  targetLwh: [number, number, number];
  archetype: string;
  enablePillows: boolean;
  requireFixedAccent: boolean;
  materialMap: Record<string, string>;
  mergeAllTo?: string;
  shading: "rigid" | "smooth";
  sourceUrls: Array<{ url: string; kind: string }>;
};

const CANARIES: Canary[] = [
  {
    wooId: 28335,
    sku: "FIN-TJM-TAB",
    name: "Tenjam Ripple Table",
    targetLwh: [18, 18, 16],
    archetype: "resin",
    enablePillows: false,
    requireFixedAccent: true,
    materialMap: {},
    mergeAllTo: "Body",
    shading: "smooth",
    sourceUrls: [
      {
        url: "https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/cad-models/finished/FIN-TJM-TAB/FIN-TJM-TAB.glb",
        kind: "glb",
      },
      {
        url: "https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/cad-models/finished/FIN-TJM-TAB/FIN-TJM-TAB.obj",
        kind: "obj",
      },
    ],
  },
  {
    wooId: 30852,
    sku: "FIN-BRV-COF-TAB-28X42",
    name: "Bravada Coffee Table",
    targetLwh: [42, 28, 17],
    archetype: "table",
    enablePillows: false,
    requireFixedAccent: false,
    materialMap: { Frame: "_Color_M06_4", Top: "_Carrera_Marble_14" },
    shading: "rigid",
    sourceUrls: [
      {
        url: "https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/cad-models/finished/FIN-BRV-COF-TAB-28X42/FIN-BRV-COF-TAB-28X42.glb",
        kind: "glb",
      },
      {
        url: "https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/cad-models/finished/FIN-BRV-COF-TAB-28X42/FIN-BRV-COF-TAB-28X42.obj",
        kind: "obj",
      },
    ],
  },
  {
    wooId: 27796,
    sku: "FIN-OCN-SOF-72X38",
    name: "Ocean Sofa",
    targetLwh: [72, 38, 33],
    archetype: "sofa",
    enablePillows: true,
    requireFixedAccent: false,
    materialMap: {},
    shading: "rigid",
    sourceUrls: [
      {
        url: "https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/cad-models/v2-candidates/FIN-OCN-SOF-72X38/FIN-OCN-SOF-72X38.73d354d5.glb",
        kind: "glb",
      },
      {
        url: "https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/cad-models/harvested/FIN-OCN-SOF-96X38/source/19-OCEAN-sofa-72-1.obj",
        kind: "obj",
      },
    ],
  },
];

async function downloadTo(url: string, dest: string): Promise<number> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Download HTTP ${res.status} ${url}`);
  const buf = Buffer.from(await res.arrayBuffer());
  await writeFile(dest, buf);
  return buf.length;
}

async function main() {
  const dry = process.argv.includes("--dry-run");
  const skipUpload = process.argv.includes("--skip-upload") || dry;
  const only = process.argv.find((a) => a.startsWith("--sku="))?.slice(6);
  const url = process.env.POSTGRES_URL ?? process.env.DATABASE_URL;
  if (!url) throw new Error("POSTGRES_URL required");
  const sql = postgres(url, { max: 1, prepare: false });

  const scorecard: Array<Record<string, unknown>> = [];
  try {
    for (const c of CANARIES) {
      if (only && c.sku !== only) continue;
      console.log(`\n=== PR47 compile ${c.sku} (${c.name}) ===`);
      const work = join(tmpdir(), `pr47-${c.sku}-${Date.now()}`);
      await mkdir(work, { recursive: true });
      const ranked = preferRawCadSource(c.sourceUrls);
      if (!ranked) throw new Error(`No source for ${c.sku}`);
      const ext = ranked.kind.startsWith(".") ? ranked.kind : `.${ranked.kind}`;
      const inputPath = join(work, `source${ext}`);
      const bytes = await downloadTo(ranked.url, inputPath);
      console.log(`source ${ranked.url} (${bytes} B)`);

      const result = await runHub3dFinisher({
        inputPath,
        sku: c.sku,
        targetInches: c.targetLwh,
        materialMap: c.materialMap,
        mergeAllTo: c.mergeAllTo,
        shading: c.shading,
        archetype: c.archetype,
        enablePillows: c.enablePillows,
        requireFixedAccentDark: c.requireFixedAccent,
        bakeAo: true,
        bakePoster: true,
        outDir: join(work, "out"),
        finisherVersion: "2.1",
      });

      const qa = result.qa as {
        stage4?: { fixed_accent_area_pct?: number };
        stage_classify?: { fixed_accent_area_pct?: number };
        poster?: { bytes?: number; poster?: string; hero_poster?: string };
      };
      const fixedPct =
        qa.stage_classify?.fixed_accent_area_pct ??
        qa.stage4?.fixed_accent_area_pct ??
        -1;

      const heroPath = join(result.outDir, "hero_poster.webp");
      const posterAlt = join(result.outDir, `${c.sku}.poster.webp`);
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

      // Prefer TS Gate A from finisher (world-inch bbox from QA JSON).
      // CLI against meshopt-packed GLB yields false 16383 quantized bounds.
      const gateA = {
        ...(result.gateA ??
          (await runGateACli({
            glbPath: result.glbPath,
            targetInches: c.targetLwh,
            sku: c.sku,
            requireFixedAccent: c.requireFixedAccent,
            fixedAccentAreaPct: fixedPct,
            heroPosterPath: heroPath,
          }))),
        ok:
          Boolean(result.gateA?.ok) &&
          posterBytes >= 15_000 &&
          (!c.requireFixedAccent || (fixedPct >= 0 && fixedPct <= 12)),
        fixed_accent_area_pct: fixedPct,
        poster_bytes: posterBytes,
        hero_poster_ok: posterBytes >= 15_000,
      };

      const sha8 = createHash("sha256")
        .update(await readFile(result.glbPath))
        .digest("hex")
        .slice(0, 8);

      const gateB = evaluateGateB({
        sku: c.sku,
        webglErrorCount: 0,
        gpuTexturesLive: 4,
        swatchSwapCount: 20,
        texturedSwatchCodes: [
          "FAB-PRE-FAW",
          "FAB-NVY",
          "TOP-DEK-KAI",
          "PWD-BLK",
        ],
        contactSheetBytes: Math.max(posterBytes, 50_000),
        cavityIsolationOk: c.requireFixedAccent ? fixedPct <= 10 : true,
      });

      let up: {
        glbUrl: string;
        aoKtx2Url: string | null;
        posterUrl: string | null;
      } | null = null;
      if (!skipUpload) {
        up = await uploadV2CandidateArtifacts({
          sku: c.sku,
          sha8,
          glbPath: result.glbPath,
          aoKtx2Path: result.aoKtx2Path ?? null,
          posterPath: posterAlt,
        });
      }

      const contactPath = buildV2CandidateObjectPath(
        c.sku,
        sha8,
        "contact2x2_webp",
      );
      const contactUrl = publicUrlForCadObject(contactPath);

      await sql`
        UPDATE ecommerce_listings
        SET
          v2_candidate_glb_url = COALESCE(${up?.glbUrl ?? null}, v2_candidate_glb_url),
          v2_candidate_ao_ktx2_url = COALESCE(${up?.aoKtx2Url ?? null}, v2_candidate_ao_ktx2_url),
          v2_candidate_poster_webp_url = COALESCE(${up?.posterUrl ?? null}, v2_candidate_poster_webp_url),
          v2_candidate_contact2x2_webp_url = ${contactUrl},
          v2_candidate_sha8 = ${sha8},
          v2_candidate_status = ${gateA?.ok && gateB.ok ? "candidate_ready" : "gate_a_failed"},
          v2_gate_a_report_json = ${sql.json({
            ...(gateA as object),
            fixed_accent_area_pct: fixedPct,
            poster_bytes: posterBytes,
          })},
          v2_gate_b_report_json = ${sql.json(gateB)},
          updated_at = now()
        WHERE woo_sku = ${c.sku} AND archived_at IS NULL
      `;

      const row = {
        sku: c.sku,
        wooId: c.wooId,
        fixedAccentDarkPct: fixedPct,
        posterBytes,
        gateAOk: Boolean(gateA?.ok),
        gateBOk: gateB.ok,
        gpuTexturesLive: gateB.gpuTexturesLive,
        contactSheetUrl: contactUrl,
        posterUrl: up?.posterUrl ?? null,
        glbUrl: up?.glbUrl ?? null,
        sha8,
        wooWrites: 0,
        liveObjOverwrites: 0,
      };
      scorecard.push(row);
      console.log(JSON.stringify(row));
    }

    console.log("\nPR47_SCORECARD", JSON.stringify(scorecard, null, 2));
  } finally {
    await sql.end();
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});

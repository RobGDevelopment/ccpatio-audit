/**
 * PR #45 — compile 3 canary v2.1 candidates → cad-models/v2-candidates/<SKU>/ only.
 * ZERO WooCommerce writes. ZERO live finished/ overwrites. Always sql.end().
 */
import { createHash } from "node:crypto";
import { mkdir, writeFile, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import postgres from "postgres";
import {
  runHub3dFinisher,
  uploadV2CandidateArtifacts,
  preferRawCadSource,
  runGateACli,
} from "../../src/server/cad/hub3dFinisher";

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
        url: "https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/cad-models/finished/FIN-TJM-TAB/FIN-TJM-TAB.obj",
        kind: "obj",
      },
      {
        url: "https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/cad-models/finished/FIN-TJM-TAB/FIN-TJM-TAB.glb",
        kind: "glb",
      },
    ],
  },
  {
    wooId: 30852,
    sku: "FIN-BRV-COF-TAB-28X42",
    name: "Bravada Coffee Table",
    // Catalog longest horizontal = 42, depth = 28, height = 17
    targetLwh: [42, 28, 17],
    archetype: "table",
    enablePillows: false,
    requireFixedAccent: false,
    materialMap: {
      Frame: "_Color_M06_4",
      Top: "_Carrera_Marble_14",
    },
    shading: "rigid",
    // Prefer finished multi-slot Frame+Top over tiny harvested stand-in OBJ.
    sourceUrls: [
      {
        url: "https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/cad-models/finished/FIN-BRV-COF-TAB-28X42/FIN-BRV-COF-TAB-28X42.glb",
        kind: "glb",
      },
      {
        url: "https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/cad-models/finished/FIN-BRV-COF-TAB-28X42/FIN-BRV-COF-TAB-28X42.obj",
        kind: "obj",
      },
      {
        url: "https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/cad-models/harvested/FIN-BRV-COF-TAB-42X42/source/28-Bravada-coffee-table-42-x-28.obj",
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
        url: "https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/cad-models/harvested/FIN-OCN-SOF-96X38/source/19-OCEAN-sofa-72-1.obj",
        kind: "obj",
      },
      {
        url: "https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/cad-models/harvested/FIN-OCN-SOF-96X38/model.glb",
        kind: "glb",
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

  console.log(
    JSON.stringify({
      phase: "pr45-compile-canaries",
      dry,
      skipUpload,
      wooWrites: 0,
      liveObjOverwrites: 0,
      note: "Outputs exclusively to cad-models/v2-candidates/<SKU>/",
    }),
  );

  const workRoot = join(tmpdir(), `pr45-canaries-${Date.now()}`);
  await mkdir(workRoot, { recursive: true });

  const scorecard: Array<Record<string, unknown>> = [];
  const sql = postgres(process.env.POSTGRES_URL!, {
    max: 1,
    ssl: "require",
    prepare: false,
    onnotice: () => {},
  });

  try {
    for (const c of CANARIES) {
      if (only && c.sku !== only && !c.sku.includes(only)) continue;
      const dir = join(workRoot, c.sku);
      await mkdir(dir, { recursive: true });

      const preferred = preferRawCadSource(c.sourceUrls);
      if (!preferred) throw new Error(`No source for ${c.sku}`);

      // Try canary-declared order first (finished multi-slot before tiny harvested),
      // then fall back to ranked preference.
      let sourceUrl = preferred.url;
      let sourceKind = preferred.kind;
      let sourceBytes = 0;
      let localInput = "";
      const ordered = [
        ...c.sourceUrls,
        ...[preferred].filter(
          (p) => !c.sourceUrls.some((u) => u.url === p.url),
        ),
      ];

      let lastErr = "";
      for (const cand of ordered) {
        try {
          const ext = cand.kind.startsWith(".")
            ? cand.kind
            : `.${cand.kind.replace(/^\./, "")}`;
          localInput = join(dir, `source${ext.startsWith(".") ? ext : `.${cand.kind}`}`);
          sourceBytes = await downloadTo(cand.url, localInput);
          sourceUrl = cand.url;
          sourceKind = cand.kind;
          lastErr = "";
          break;
        } catch (e) {
          lastErr = String(e);
        }
      }
      if (!localInput || lastErr) {
        throw new Error(`Failed to download source for ${c.sku}: ${lastErr}`);
      }

      // Old .obj size (for scorecard) — probe finished/harvested obj if different
      let oldObjBytes: number | null = sourceKind === "obj" ? sourceBytes : null;
      for (const u of c.sourceUrls) {
        if (u.url.endsWith(".obj") && u.url.includes("/finished/")) {
          try {
            const head = await fetch(u.url, { method: "HEAD" });
            const len = head.headers.get("content-length");
            if (len) oldObjBytes = Number(len);
          } catch {
            /* ignore */
          }
        }
      }

      const outDir = join(dir, "out");
      await mkdir(outDir, { recursive: true });

      console.log(`\n=== Compiling ${c.sku} (${c.name}) from ${sourceKind} ===`);
      console.log("source", sourceUrl, "bytes", sourceBytes);

      const result = await runHub3dFinisher({
        inputPath: localInput,
        sku: c.sku,
        targetInches: c.targetLwh,
        materialMap: c.materialMap,
        mergeAllTo: c.mergeAllTo,
        shading: c.shading,
        finisherVersion: "2.1",
        archetype: c.archetype,
        enablePillows: c.enablePillows,
        requireFixedAccentDark: c.requireFixedAccent,
        bakeAo: true,
        bakePoster: true,
        outDir,
        repoRoot: process.cwd(),
      });

      const gateAPath = join(outDir, `${c.sku}.gate-a.json`);
      let gateA = result.gateA;
      const rawGlb = join(outDir, `${c.sku}.raw.glb`);
      try {
        const { access } = await import("node:fs/promises");
        let gateTarget = result.glbPath;
        try {
          await access(rawGlb);
          gateTarget = rawGlb;
        } catch {
          /* use packed */
        }
        gateA = await runGateACli({
          glbPath: gateTarget,
          targetInches: c.targetLwh,
          sku: c.sku,
          requireFixedAccent: c.requireFixedAccent,
          outJson: gateAPath,
          repoRoot: process.cwd(),
        });
      } catch (e) {
        console.warn("Gate A CLI warn", e);
        await writeFile(gateAPath, JSON.stringify(gateA, null, 2), "utf8");
      }

      const glbStat = await stat(result.glbPath);
      const sha8 =
        result.sha8 ||
        createHash("sha256")
          .update(await readFile(result.glbPath))
          .digest("hex")
          .slice(0, 8);

      let upload: Record<string, unknown> | null = null;
      if (!skipUpload) {
        const up = await uploadV2CandidateArtifacts({
          sku: c.sku,
          sha8,
          glbPath: result.glbPath,
          aoKtx2Path: result.aoKtx2Path,
          posterPath: result.posterPath,
          gateAPath,
        });
        // Refuse if any path escaped v2-candidates
        for (const p of up.objectPaths) {
          if (!p.startsWith("v2-candidates/")) {
            throw new Error(`FATAL live path escape: ${p}`);
          }
        }
        upload = up as unknown as Record<string, unknown>;

        await sql`
          update ecommerce_listings set
            v2_candidate_glb_url = ${up.glbUrl},
            v2_candidate_ao_ktx2_url = ${up.aoKtx2Url},
            v2_candidate_poster_webp_url = ${up.posterUrl},
            v2_candidate_sha8 = ${sha8},
            v2_candidate_status = ${gateA?.ok ? "candidate_ready" : "gate_a_failed"},
            v2_gate_a_report_json = ${sql.json(gateA as never)},
            viewer_3d_engine = 'legacy_obj'
          where global_sku = ${c.sku} or woo_sku = ${c.sku}
        `;
      }

      const aoBytes = result.aoKtx2Path
        ? (await stat(result.aoKtx2Path)).size
        : result.aoPngPath
          ? (await stat(result.aoPngPath)).size
          : null;
      const posterBytes = result.posterPath
        ? (await stat(result.posterPath)).size
        : null;

      const row = {
        wooId: c.wooId,
        sku: c.sku,
        name: c.name,
        sourceUrl,
        sourceKind,
        sourceBytes,
        oldObjBytes,
        newGlbBytes: glbStat.size,
        sha8,
        gateAOk: gateA?.ok ?? false,
        gateAErrors: gateA?.errors ?? [],
        fixedAccentPct:
          (result.qa as { stage_classify?: { fixed_accent_area_pct?: number } })
            ?.stage_classify?.fixed_accent_area_pct ?? null,
        aoBytes,
        posterBytes,
        usemtl: result.usemtl,
        bbox: result.bboxInches,
        upload,
      };
      scorecard.push(row);
      console.log(JSON.stringify(row, null, 2));
    }

    const outScore = join(workRoot, "pr45-canary-scorecard.json");
    await writeFile(outScore, JSON.stringify(scorecard, null, 2), "utf8");
    console.log("\nSCORECARD_PATH", outScore);
    console.log(
      JSON.stringify(
        {
          ok: scorecard.every((r) => r.gateAOk),
          canaries: scorecard.length,
          wooWrites: 0,
          liveObjOverwrites: 0,
        },
        null,
        2,
      ),
    );
  } finally {
    await sql.end();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

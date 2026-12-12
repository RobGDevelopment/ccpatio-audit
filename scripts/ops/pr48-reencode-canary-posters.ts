/**
 * PR #48 — re-encode the 3 canary hero posters to lossy WebP (15–120 KB)
 * and refresh Hub telemetry. ZERO Woo writes. Always sql.end().
 */
import { mkdir, writeFile, copyFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import postgres from "postgres";
import {
  encodeLossyHeroPosterWebp,
  uploadV2CandidateArtifacts,
} from "../../src/server/cad/hub3dFinisher";
import { FINISHER_V21_CONTRACT } from "../../src/server/cad/v2CandidatePaths";
import { loadSentinelWooCredentialsFromHub } from "../../src/server/sentinel/wooReadonly";

const CANARIES = [
  { wooId: 28335, sku: "FIN-TJM-TAB" },
  { wooId: 30852, sku: "FIN-BRV-COF-TAB-28X42" },
  { wooId: 27796, sku: "FIN-OCN-SOF-72X38" },
];

async function download(url: string): Promise<Buffer> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status} ${url}`);
  return Buffer.from(await res.arrayBuffer());
}

async function main() {
  const postgresUrl = process.env.POSTGRES_URL ?? "";
  if (!postgresUrl) throw new Error("POSTGRES_URL required");

  const woo = await loadSentinelWooCredentialsFromHub(postgresUrl);
  if (woo.host !== "www.ccpatio.com") {
    throw new Error(`REFUSED Woo host ${woo.host}`);
  }
  console.log(JSON.stringify({ wooHost: woo.host, wooWrites: 0 }));

  const sql = postgres(postgresUrl, {
    max: 1,
    ssl: postgresUrl.includes("localhost") ? false : "require",
    prepare: false,
    onnotice: () => {},
  });

  const scorecard: Array<Record<string, unknown>> = [];
  const work = join(tmpdir(), `pr48-posters-${Date.now()}`);
  await mkdir(work, { recursive: true });

  try {
    for (const c of CANARIES) {
      const rows = await sql<{
        woo_sku: string | null;
        v2_candidate_poster_webp_url: string | null;
        v2_candidate_glb_url: string | null;
        v2_candidate_ao_ktx2_url: string | null;
        v2_candidate_sha8: string | null;
        v2_candidate_status: string | null;
        v2_gate_a_report_json: unknown;
      }[]>`
        SELECT woo_sku, v2_candidate_poster_webp_url, v2_candidate_glb_url,
               v2_candidate_ao_ktx2_url, v2_candidate_sha8, v2_candidate_status,
               v2_gate_a_report_json
        FROM ecommerce_listings
        WHERE woo_sku = ${c.sku} AND archived_at IS NULL
        LIMIT 1
      `;
      const row = rows[0];
      if (!row?.v2_candidate_poster_webp_url) {
        scorecard.push({ sku: c.sku, error: "missing_poster_url" });
        continue;
      }

      const beforeBuf = await download(row.v2_candidate_poster_webp_url);
      const beforeBytes = beforeBuf.length;
      const dir = join(work, c.sku);
      await mkdir(dir, { recursive: true });
      const srcPath = join(dir, "before.webp");
      const outPath = join(dir, "hero_poster.webp");
      await writeFile(srcPath, beforeBuf);

      const encoded = await encodeLossyHeroPosterWebp(srcPath, outPath);
      const namedPoster = join(
        dir,
        `${c.sku}.poster.${row.v2_candidate_sha8 ?? "reenc"}.webp`,
      );
      await copyFile(outPath, namedPoster);

      // Size-only gate for re-encode path (dims already proven on canaries).
      const sizeOk =
        encoded.bytes >= FINISHER_V21_CONTRACT.gateA.heroPosterMinBytes &&
        encoded.bytes <= FINISHER_V21_CONTRACT.gateA.heroPosterMaxBytes;

      let posterUrl: string | null = null;
      if (row.v2_candidate_glb_url && row.v2_candidate_sha8) {
        // Download existing GLB so upload helper can re-publish poster beside it.
        const glbPath = join(dir, `${c.sku}.${row.v2_candidate_sha8}.glb`);
        await writeFile(glbPath, await download(row.v2_candidate_glb_url));
        let aoPath: string | null = null;
        if (row.v2_candidate_ao_ktx2_url) {
          aoPath = join(dir, `${c.sku}.ao.${row.v2_candidate_sha8}.ktx2`);
          await writeFile(aoPath, await download(row.v2_candidate_ao_ktx2_url));
        }
        const up = await uploadV2CandidateArtifacts({
          sku: c.sku,
          sha8: row.v2_candidate_sha8,
          glbPath,
          aoKtx2Path: aoPath,
          posterPath: namedPoster,
        });
        posterUrl = up.posterUrl;
      }

      const prevStatus = row.v2_candidate_status ?? "none";
      const nextStatus =
        prevStatus === "approved_staged" ? "approved_staged" : "candidate_ready";

      const report = {
        ...(typeof row.v2_gate_a_report_json === "object" &&
        row.v2_gate_a_report_json
          ? (row.v2_gate_a_report_json as object)
          : {}),
        poster_bytes_before: beforeBytes,
        poster_bytes: encoded.bytes,
        poster_quality: encoded.quality,
        poster_encode: "lossy_webp_q80",
        size_gate_ok: sizeOk,
        reencoded_at: new Date().toISOString(),
        woo_writes: 0,
      };

      await sql`
        UPDATE ecommerce_listings
        SET
          v2_candidate_poster_webp_url = COALESCE(${posterUrl}, v2_candidate_poster_webp_url),
          v2_candidate_status = CASE
            WHEN v2_candidate_status = 'approved_staged' THEN 'approved_staged'
            WHEN ${sizeOk} THEN ${nextStatus}
            ELSE 'gate_a_failed'
          END,
          v2_gate_a_report_json = ${sql.json(report)},
          updated_at = now()
        WHERE woo_sku = ${c.sku} AND archived_at IS NULL
      `;

      const entry = {
        sku: c.sku,
        wooId: c.wooId,
        beforeBytes,
        afterBytes: encoded.bytes,
        quality: encoded.quality,
        sizeOk,
        posterUrl,
        sha8: row.v2_candidate_sha8,
        status: sizeOk ? nextStatus : "gate_a_failed",
        wooWrites: 0,
      };
      scorecard.push(entry);
      console.log(JSON.stringify(entry));
    }

    console.log("\nPR48_POSTER_SCORECARD", JSON.stringify(scorecard, null, 2));
  } finally {
    await sql.end();
  }
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});

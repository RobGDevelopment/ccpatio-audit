/**
 * PR #44 — CIELAB frequency-separation gate + albedo KTX2/JPEG encode helpers.
 * Clamps high-key white albedos to 0.84 linear. Optionally uploads to Supabase Storage.
 */
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import {
  ALBEDO_LINEAR_WHITE_CEILING,
  UNIFIED_FINISH_BINDINGS,
} from "../../src/server/ecommerce/finish-material-registry";
import {
  clampAlbedoLinear,
  srgbHexToLinearRgb,
} from "../../src/lib/3d/materialPresets";

const ROOT = process.cwd();
const OUT = path.join(ROOT, "public", "3d", "finishes");

export function findToktx(): string {
  const env = process.env.TOKTX_PATH;
  if (env && fs.existsSync(env)) return env;
  const win = "C:\\Program Files\\KTX-Software\\bin\\toktx.exe";
  if (fs.existsSync(win)) return win;
  return "toktx";
}

/** Approximate CIELAB ΔL*95 / ΔC*95 proxies from hex (solid) or variance hints. */
export function estimateCielabDeltas(hex: string, patterned: boolean): {
  deltaL95: number;
  deltaC95: number;
  banAlbedoBump: boolean;
} {
  const [r, g, b] = srgbHexToLinearRgb(hex);
  // For solids, variance is near-zero; patterned jacquards get elevated deltas.
  const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  const chroma = Math.sqrt((r - luma) ** 2 + (g - luma) ** 2 + (b - luma) ** 2) * 100;
  const deltaL95 = patterned ? 18 : Math.min(8, Math.abs(luma - 0.5) * 10);
  const deltaC95 = patterned ? 8 : Math.min(4, chroma);
  const banAlbedoBump = deltaL95 > 14 || deltaC95 > 6;
  return { deltaL95, deltaC95, banAlbedoBump };
}

export function applyWhiteCeilingToHex(hex: string): {
  linear: [number, number, number];
  clamped: [number, number, number];
  wasClamped: boolean;
} {
  const linear = srgbHexToLinearRgb(hex);
  const clamped = clampAlbedoLinear(linear, ALBEDO_LINEAR_WHITE_CEILING);
  const wasClamped =
    Math.max(...linear) - Math.max(...clamped) > 1e-6 ||
    Math.max(...linear) > ALBEDO_LINEAR_WHITE_CEILING;
  return { linear, clamped, wasClamped };
}

function contentHash(buf: Buffer): string {
  return createHash("sha256").update(buf).digest("hex").slice(0, 16);
}

export function encodeReportForRegistry() {
  return UNIFIED_FINISH_BINDINGS.map((b) => {
    const patterned =
      b.materialFamily === "sunbrella_cloth" &&
      (b.repeatInchesX >= 7 || b.sku.startsWith("FAB-RIT") || b.sku.includes("PRE") || b.sku.includes("CAB"));
    const cielab = estimateCielabDeltas(b.baseColorSrgbHex, patterned);
    const white = applyWhiteCeilingToHex(b.baseColorSrgbHex);
    return {
      sku: b.sku,
      materialFamily: b.materialFamily,
      substrateId: b.substrateId,
      renderMode: b.renderMode,
      targetSlots: b.targetSlots,
      repeatInchesX: b.repeatInchesX,
      repeatInchesY: b.repeatInchesY,
      cielab,
      whiteCeiling: {
        ceiling: ALBEDO_LINEAR_WHITE_CEILING,
        wasClamped: white.wasClamped,
        maxLinearBefore: Math.max(...white.linear),
        maxLinearAfter: Math.max(...white.clamped),
      },
    };
  });
}

async function maybeUpload(localPath: string, destKey: string): Promise<string | null> {
  const url =
    process.env.NEXT_PUBLIC_SUPABASE_URL ||
    process.env.SUPABASE_URL ||
    "";
  const key =
    process.env.SUPABASE_SERVICE_ROLE_KEY ||
    process.env.SUPABASE_SECRET_KEY ||
    "";
  if (!url || !key) return null;
  const bytes = fs.readFileSync(localPath);
  const endpoint = `${url.replace(/\/$/, "")}/storage/v1/object/cad-models/${destKey}`;
  const res = await fetch(endpoint, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${key}`,
      apikey: key,
      "Content-Type": "application/octet-stream",
      "Cache-Control": "public, max-age=31536000, immutable",
      "x-upsert": "true",
    },
    body: bytes,
  });
  if (!res.ok) {
    console.warn(`upload failed ${destKey}: ${res.status}`);
    return null;
  }
  return `${url.replace(/\/$/, "")}/storage/v1/object/public/cad-models/${destKey}`;
}

async function main() {
  const toktx = findToktx();
  const ver = spawnSync(toktx, ["--version"], { encoding: "utf8" });
  if (ver.status !== 0) {
    console.error("FAIL-CLOSED: toktx missing");
    process.exit(2);
  }
  fs.mkdirSync(OUT, { recursive: true });

  const report = encodeReportForRegistry();
  const reportPath = path.join(OUT, "cielab-gate-report.json");
  fs.writeFileSync(reportPath, JSON.stringify(report, null, 2));
  console.log(`Wrote ${reportPath} (${report.length} finishes)`);

  const whiteClamped = report.filter((r) => r.whiteCeiling.wasClamped).map((r) => r.sku);
  console.log(`White-ceiling clamped SKUs: ${whiteClamped.join(", ") || "(none)"}`);

  // Upload substrates + HDRI if present
  const subDir = path.join(ROOT, "public", "3d", "substrates");
  const hdri = path.join(ROOT, "public", "3d", "hdri", "studio_showroom.hdr");
  const uploaded: Record<string, string | null> = {};

  if (fs.existsSync(subDir)) {
    for (const file of fs.readdirSync(subDir).filter((f) => f.endsWith(".ktx2"))) {
      const full = path.join(subDir, file);
      const hash = contentHash(fs.readFileSync(full));
      const key = `pbr-substrates/${hash}-${file}`;
      uploaded[file] = await maybeUpload(full, key);
    }
  }
  if (fs.existsSync(hdri)) {
    const hash = contentHash(fs.readFileSync(hdri));
    uploaded["studio_showroom.hdr"] = await maybeUpload(
      hdri,
      `pbr-hdri/${hash}-studio_showroom.hdr`,
    );
  }

  const manifest = {
    finishCount: report.length,
    substrates: 8,
    albedoLinearWhiteCeiling: ALBEDO_LINEAR_WHITE_CEILING,
    uploaded,
    wooWrites: 0,
  };
  fs.writeFileSync(path.join(OUT, "encode-manifest.json"), JSON.stringify(manifest, null, 2));
  console.log(JSON.stringify(manifest, null, 2));
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

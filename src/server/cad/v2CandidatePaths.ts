/**
 * PR #45 — fail-closed path helpers for Finisher v2.1 candidate storage.
 * Live finished/ harvest paths are NEVER writable from the v2 pipeline.
 */

export const CAD_MODELS_BUCKET = "cad-models";

export const SUPABASE_CAD_MODELS_PUBLIC_PREFIX =
  "https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/cad-models/";

/** Exclusive write root for Finisher v2.1 outputs. */
export const V2_CANDIDATES_PREFIX = "v2-candidates/";

/** Live publish prefixes that must never be overwritten by PR #45/#46. */
export const LIVE_CAD_WRITE_DENY_PREFIXES = [
  "finished/",
  "harvested/",
  "uploads/",
  "raw/",
] as const;

export type V2CandidateArtifactKind =
  | "glb"
  | "ao_ktx2"
  | "poster_webp"
  | "contact2x2_webp"
  | "qa_json"
  | "gate_a"
  | "gate_b";

export function assertV2CandidateStoragePath(objectPath: string): string {
  const normalized = objectPath.replace(/^\/+/, "").replace(/\\/g, "/");
  if (!normalized.startsWith(V2_CANDIDATES_PREFIX)) {
    throw new Error(
      `Refusing non-candidate CAD write path "${normalized}" — only ${V2_CANDIDATES_PREFIX}<SKU>/ is allowed`,
    );
  }
  for (const deny of LIVE_CAD_WRITE_DENY_PREFIXES) {
    if (normalized.startsWith(deny)) {
      throw new Error(`Refusing live CAD overwrite path "${normalized}"`);
    }
  }
  if (normalized.includes("..")) {
    throw new Error(`Refusing path traversal in "${normalized}"`);
  }
  return normalized;
}

export function buildV2CandidateObjectPath(
  sku: string,
  sha8: string,
  kind: V2CandidateArtifactKind,
): string {
  const safeSku = sku.trim().toUpperCase();
  if (!/^[A-Z0-9][A-Z0-9._-]{1,63}$/.test(safeSku)) {
    throw new Error(`Invalid SKU for v2 candidate path: ${sku}`);
  }
  const safeSha = sha8.trim().toLowerCase();
  if (!/^[a-f0-9]{8}$/.test(safeSha)) {
    throw new Error(`Invalid sha8 for v2 candidate path: ${sha8}`);
  }
  const file =
    kind === "glb"
      ? `${safeSku}.${safeSha}.glb`
      : kind === "ao_ktx2"
        ? `${safeSku}.ao.${safeSha}.ktx2`
        : kind === "poster_webp"
          ? `${safeSku}.poster.${safeSha}.webp`
          : kind === "contact2x2_webp"
            ? `${safeSku}.contact2x2.${safeSha}.webp`
            : kind === "gate_a"
              ? `${safeSku}.gate-a.${safeSha}.json`
              : kind === "gate_b"
                ? `${safeSku}.gate-b.${safeSha}.json`
                : `${safeSku}.qa.${safeSha}.json`;
  return assertV2CandidateStoragePath(
    `${V2_CANDIDATES_PREFIX}${safeSku}/${file}`,
  );
}

export function publicUrlForCadObject(objectPath: string): string {
  const normalized = assertV2CandidateStoragePath(objectPath);
  return `${SUPABASE_CAD_MODELS_PUBLIC_PREFIX}${normalized}`;
}

/**
 * Prefer raw multi-material harvested .dae/.skp/.glb before collapsing to a
 * single-slot v1 finished .obj. Order is intentional / fail-soft.
 */
export function rankCadSourceCandidates(
  candidates: Array<{ url: string; kind: string }>,
): Array<{ url: string; kind: string; score: number }> {
  const scoreOf = (kind: string, url: string): number => {
    const k = kind.toLowerCase();
    const u = url.toLowerCase();
    if (u.includes("/v2-candidates/")) return -100; // never re-ingest candidates as source
    if (k === "dae" || u.endsWith(".dae")) return 100;
    if (k === "skp" || u.endsWith(".skp")) return 90;
    if (u.includes("/harvested/") && (u.endsWith(".glb") || k === "glb")) return 80;
    if (u.includes("/source/") && u.endsWith(".obj")) return 70;
    if (u.includes("/harvested/") && u.endsWith(".obj")) return 65;
    if (u.includes("/finished/") && u.endsWith(".glb")) return 40;
    if (u.includes("/finished/") && u.endsWith(".obj")) return 20; // last resort single-slot
    return 10;
  };
  return candidates
    .map((c) => ({ ...c, score: scoreOf(c.kind, c.url) }))
    .filter((c) => c.score > 0)
    .sort((a, b) => b.score - a.score);
}

export const FINISHER_V21_CONTRACT = {
  version: "2.1.1",
  samples: 32,
  tileSize: 1024,
  bevelMmRigid: 2,
  weldBevelShaderMm: 3.5,
  cushionCrownIn: 0.28,
  cushionCrownWidthIn: 4.5,
  weltWidthIn: 0.16,
  uv0UnitsPerInch: 1.0,
  gltfpackArgs: [
    "-cc",
    "-kn",
    "-km",
    "-ke",
    "-vp",
    "14",
    "-vn",
    "10",
    "-vt",
    "16",
  ] as const,
  toktxArgs: ["--t2", "--uastc", "2", "--zcmp", "18"] as const,
  fixedAccentDarkHex: "#18181A",
  fixedAccentDarkRoughness: 0.58,
  poster: {
    clipStart: 0.5,
    clipEnd: 2500.0,
    fovDeg: 35,
    azimuthDeg: 38,
    elevationDeg: 23,
    distanceFactor: 1.45,
  },
  gateA: {
    dimToleranceIn: 1.5,
    floorMinYIn: [-0.15, 0.15] as const,
    fluteDihedralDeg: 38,
    fluteDotMax: 0.85,
    smoothDihedralDeg: 12,
    smoothDotMin: 0.98,
    /** PR #47 fail-closed: Fixed_Accent_Dark must never exceed 12% mesh area. */
    fixedAccentDarkAreaMaxPct: 12.0,
    /** True grab-handle pocket hard ceiling used by Finisher classifier. */
    fixedAccentDarkAreaHardMaxPct: 10.0,
    /** PR #48 — two-sided poster gate: blank clip (<15 KB) AND mobile LCP bomb (>120 KB). */
    heroPosterMinBytes: 15_000,
    heroPosterMaxBytes: 120_000,
    /** Lossy WebP encode target (quality 80 → typically 35–95 KB). */
    heroPosterWebpQuality: 80,
    heroPosterMaxEdge: 1600,
  },
  cavityIsolation: {
    /** ≥ 95° ⇒ repeating flute / waist band (stay Body). */
    maxAzimuthalSpanDeg: 95,
    minElevationFrac: 0.3,
    maxElevationFrac: 0.98,
    undersideNyMax: -0.55,
    baseYFracMax: 0.15,
    minClusterAreaPct: 0.25,
    maxClusterAreaPct: 7.0,
  },
  sharpEdgeDeg: {
    Frame: 32,
    Top: 32,
    Ironwood: 32,
    Fixed_Accent_Dark: 32,
    Body: 30,
    Cushion: 58,
    Pillows: 62,
  } as const,
} as const;

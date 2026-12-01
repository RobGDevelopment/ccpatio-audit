/**
 * Parse GLB JSON chunk for mesh / material / node names (no Three.js).
 * Used by harvest material-slot mapping and meter-scale bounds checks.
 */

import type { GlbSummary } from "@/lib/intake/glb-summary";

export type GlbMeshInspect = {
  valid: boolean;
  reason?: string;
  materialNames: string[];
  meshNames: string[];
  nodeNames: string[];
  /** All unique names useful for slot heuristics. */
  allNames: string[];
  boundsMeters?: [number, number, number];
  unitsLookOdd?: boolean;
};

const GLTF_MAGIC = 0x46546c67;
const JSON_CHUNK_TYPE = 0x4e4f534a;
const MAX_JSON_CHUNK_BYTES = 5 * 1024 * 1024;

type GltfJson = {
  meshes?: Array<{ name?: string }>;
  materials?: Array<{ name?: string }>;
  nodes?: Array<{
    name?: string;
    mesh?: number;
    scale?: number[];
  }>;
  accessors?: Array<{ min?: number[]; max?: number[] }>;
};

function collectNames(entries: Array<{ name?: string }> | undefined): string[] {
  if (!Array.isArray(entries)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const e of entries) {
    const n = typeof e?.name === "string" ? e.name.trim() : "";
    if (!n || seen.has(n)) continue;
    seen.add(n);
    out.push(n);
  }
  return out;
}

function boundsFromAccessors(
  gltf: GltfJson,
): { boundsMeters: [number, number, number]; unitsLookOdd: boolean } | null {
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  if (!Array.isArray(gltf.accessors)) return null;
  for (const acc of gltf.accessors) {
    if (acc.min && acc.max && acc.min.length >= 3 && acc.max.length >= 3) {
      minX = Math.min(minX, acc.min[0]!);
      minY = Math.min(minY, acc.min[1]!);
      minZ = Math.min(minZ, acc.min[2]!);
      maxX = Math.max(maxX, acc.max[0]!);
      maxY = Math.max(maxY, acc.max[1]!);
      maxZ = Math.max(maxZ, acc.max[2]!);
    }
  }
  if (!Number.isFinite(minX) || !Number.isFinite(maxX)) return null;
  let sizeX = Math.abs(maxX - minX);
  let sizeY = Math.abs(maxY - minY);
  let sizeZ = Math.abs(maxZ - minZ);
  if (gltf.nodes?.length) {
    for (const node of gltf.nodes) {
      if (node.scale && node.scale.length >= 3) {
        sizeX *= Math.abs(node.scale[0]!);
        sizeY *= Math.abs(node.scale[1]!);
        sizeZ *= Math.abs(node.scale[2]!);
        break;
      }
    }
  }
  const maxDim = Math.max(sizeX, sizeY, sizeZ);
  return {
    boundsMeters: [sizeX, sizeY, sizeZ],
    unitsLookOdd: maxDim < 0.05 || maxDim > 20,
  };
}

/** Inspect a GLB ArrayBuffer / Uint8Array / Buffer for names + meter bounds. */
export function inspectGlbBytes(bytes: ArrayBuffer | Uint8Array): GlbMeshInspect {
  const u8 =
    bytes instanceof Uint8Array
      ? bytes
      : new Uint8Array(bytes);
  if (u8.byteLength < 20) {
    return {
      valid: false,
      reason: "FILE_TOO_SMALL",
      materialNames: [],
      meshNames: [],
      nodeNames: [],
      allNames: [],
    };
  }
  const view = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  if (view.getUint32(0, true) !== GLTF_MAGIC) {
    return {
      valid: false,
      reason: "INVALID_MAGIC",
      materialNames: [],
      meshNames: [],
      nodeNames: [],
      allNames: [],
    };
  }
  if (view.getUint32(4, true) !== 2) {
    return {
      valid: false,
      reason: "UNSUPPORTED_VERSION",
      materialNames: [],
      meshNames: [],
      nodeNames: [],
      allNames: [],
    };
  }
  const chunkLength = view.getUint32(12, true);
  const chunkType = view.getUint32(16, true);
  if (chunkType !== JSON_CHUNK_TYPE) {
    return {
      valid: false,
      reason: "INVALID_CHUNK_TYPE",
      materialNames: [],
      meshNames: [],
      nodeNames: [],
      allNames: [],
    };
  }
  if (chunkLength > MAX_JSON_CHUNK_BYTES) {
    return {
      valid: false,
      reason: "JSON_CHUNK_TOO_LARGE",
      materialNames: [],
      meshNames: [],
      nodeNames: [],
      allNames: [],
    };
  }
  if (20 + chunkLength > u8.byteLength) {
    return {
      valid: false,
      reason: "TRUNCATED",
      materialNames: [],
      meshNames: [],
      nodeNames: [],
      allNames: [],
    };
  }
  const jsonText = new TextDecoder().decode(u8.subarray(20, 20 + chunkLength));
  let gltf: GltfJson;
  try {
    gltf = JSON.parse(jsonText) as GltfJson;
  } catch {
    return {
      valid: false,
      reason: "CORRUPTED_JSON",
      materialNames: [],
      meshNames: [],
      nodeNames: [],
      allNames: [],
    };
  }

  const materialNames = collectNames(gltf.materials);
  const meshNames = collectNames(gltf.meshes);
  const nodeNames = collectNames(gltf.nodes);
  const allSeen = new Set<string>();
  const allNames: string[] = [];
  for (const n of [...materialNames, ...meshNames, ...nodeNames]) {
    if (allSeen.has(n)) continue;
    allSeen.add(n);
    allNames.push(n);
  }
  const bounds = boundsFromAccessors(gltf);
  return {
    valid: true,
    materialNames,
    meshNames,
    nodeNames,
    allNames,
    ...(bounds ?? {}),
  };
}

/** Merge inspect result into a GlbSummary-compatible shape for callers that already use that type. */
export function inspectToSummary(inspect: GlbMeshInspect): Pick<
  GlbSummary,
  "valid" | "reason" | "boundsMeters" | "unitsLookOdd"
> {
  return {
    valid: inspect.valid,
    ...(inspect.reason ? { reason: inspect.reason } : {}),
    ...(inspect.boundsMeters ? { boundsMeters: inspect.boundsMeters } : {}),
    ...(inspect.unitsLookOdd !== undefined ? { unitsLookOdd: inspect.unitsLookOdd } : {}),
  };
}

/** Catalog / merchandising display dims (inches). Never freight packaging cubes. */
export type CatalogDisplayDimsInches = {
  widthIn?: number | null;
  depthIn?: number | null;
  heightIn?: number | null;
};

export type MeshScaleSeverity = "ok" | "warn" | "reject";

/**
 * Result of comparing GLB meter bounds to catalog display inches.
 * `freightSafe: true` is a charter marker — callers must not write these
 * values into `catalog_ship_profiles` / freight L×W×H / weight fields.
 */
export type MeshScaleValidation = {
  severity: MeshScaleSeverity;
  reason: string | null;
  boundsMeters: [number, number, number] | null;
  boundsInches: [number, number, number] | null;
  displayInchesSorted: [number, number, number] | null;
  /** Largest mesh/display ratio across sorted axes (1 = match). */
  maxRatio: number | null;
  unitsLookOdd: boolean;
  freightSafe: true;
};

export const INCH_TO_METER = 0.0254;
/** Absolute meter span that is never plausible for patio furniture. */
export const MESH_ABS_MIN_METERS = 0.05;
export const MESH_ABS_MAX_METERS = 20;
/** Soft / hard mismatch vs catalog display dims (axis-sorted). */
export const MESH_SCALE_WARN_RATIO = 1.25;
export const MESH_SCALE_REJECT_RATIO = 2;

export function metersToInches(meters: number): number {
  return meters / INCH_TO_METER;
}

export function inchesToMeters(inches: number): number {
  return inches * INCH_TO_METER;
}

function finitePositive(n: unknown): number | null {
  if (typeof n !== "number" || !Number.isFinite(n) || n <= 0) return null;
  return n;
}

function sortedTriple(a: number, b: number, c: number): [number, number, number] {
  return [a, b, c].sort((x, y) => x - y) as [number, number, number];
}

/**
 * Validate mesh AABB against real-world patio scale and optional catalog
 * display dimensions. Axis order is ignored (sorted) so a Z-up vs Y-up
 * export does not false-reject. Never returns freight write instructions.
 */
export function validateMeshScaleAgainstDisplayDims(input: {
  boundsMeters?: [number, number, number] | null;
  unitsLookOdd?: boolean;
  displayDimsInches?: CatalogDisplayDimsInches | null;
  warnRatio?: number;
  rejectRatio?: number;
}): MeshScaleValidation {
  const warnRatio = input.warnRatio ?? MESH_SCALE_WARN_RATIO;
  const rejectRatio = input.rejectRatio ?? MESH_SCALE_REJECT_RATIO;
  const bounds = input.boundsMeters ?? null;
  const unitsLookOdd = Boolean(input.unitsLookOdd);

  if (!bounds) {
    return {
      severity: unitsLookOdd ? "warn" : "ok",
      reason: unitsLookOdd ? "units_look_odd_no_bounds" : "no_bounds",
      boundsMeters: null,
      boundsInches: null,
      displayInchesSorted: null,
      maxRatio: null,
      unitsLookOdd,
      freightSafe: true,
    };
  }

  const [mx, my, mz] = bounds;
  const maxDim = Math.max(mx, my, mz);
  const boundsInches: [number, number, number] = [
    metersToInches(mx),
    metersToInches(my),
    metersToInches(mz),
  ];

  if (maxDim < MESH_ABS_MIN_METERS || maxDim > MESH_ABS_MAX_METERS) {
    return {
      severity: "reject",
      reason:
        maxDim < MESH_ABS_MIN_METERS
          ? "mesh_too_small_for_real_world"
          : "mesh_too_large_for_real_world",
      boundsMeters: bounds,
      boundsInches,
      displayInchesSorted: null,
      maxRatio: null,
      unitsLookOdd: true,
      freightSafe: true,
    };
  }

  const w = finitePositive(input.displayDimsInches?.widthIn);
  const d = finitePositive(input.displayDimsInches?.depthIn);
  const h = finitePositive(input.displayDimsInches?.heightIn);
  const displayParts = [w, d, h].filter((n): n is number => n != null);

  if (displayParts.length < 2) {
    return {
      severity: unitsLookOdd ? "warn" : "ok",
      reason: unitsLookOdd
        ? "units_look_odd"
        : displayParts.length === 0
          ? null
          : "display_dims_incomplete",
      boundsMeters: bounds,
      boundsInches,
      displayInchesSorted: null,
      maxRatio: null,
      unitsLookOdd,
      freightSafe: true,
    };
  }

  // Pad incomplete triples with the median display value so sorting stays 3-axis.
  while (displayParts.length < 3) {
    displayParts.push(displayParts[displayParts.length - 1]!);
  }
  const displaySorted = sortedTriple(displayParts[0]!, displayParts[1]!, displayParts[2]!);
  const meshSorted = sortedTriple(boundsInches[0], boundsInches[1], boundsInches[2]);

  let maxRatio = 1;
  for (let i = 0; i < 3; i += 1) {
    const display = displaySorted[i]!;
    const mesh = meshSorted[i]!;
    if (display <= 0 || mesh <= 0) continue;
    const ratio = Math.max(mesh / display, display / mesh);
    if (ratio > maxRatio) maxRatio = ratio;
  }

  if (maxRatio >= rejectRatio) {
    return {
      severity: "reject",
      reason: "mesh_vs_display_scale_mismatch",
      boundsMeters: bounds,
      boundsInches,
      displayInchesSorted: displaySorted,
      maxRatio,
      unitsLookOdd: unitsLookOdd || maxRatio >= rejectRatio,
      freightSafe: true,
    };
  }
  if (maxRatio >= warnRatio || unitsLookOdd) {
    return {
      severity: "warn",
      reason:
        unitsLookOdd && maxRatio < warnRatio
          ? "units_look_odd"
          : "mesh_vs_display_scale_drift",
      boundsMeters: bounds,
      boundsInches,
      displayInchesSorted: displaySorted,
      maxRatio,
      unitsLookOdd,
      freightSafe: true,
    };
  }

  return {
    severity: "ok",
    reason: null,
    boundsMeters: bounds,
    boundsInches,
    displayInchesSorted: displaySorted,
    maxRatio,
    unitsLookOdd: false,
    freightSafe: true,
  };
}

/**
 * Phase G4 — operator-facing source accuracy for cut lists / shop build plans.
 * Distinct from hygiene confidence (`stated` / `inferred` / `low`) so Phoenix
 * can see exact CAD vs mesh/AABB estimation without losing confidence nuance.
 */
export type SourceAccuracy = "exact_cad" | "glb_mesh_estimate";

export const SOURCE_ACCURACY_LABELS: Record<SourceAccuracy, string> = {
  exact_cad: "Exact CAD",
  glb_mesh_estimate: "GLB mesh estimate",
};

/**
 * Map CAD extension + hygiene confidence onto source accuracy.
 * DAE weldments and stated component measurements → `exact_cad`.
 * GLB AABB / mesh heuristics → `glb_mesh_estimate`.
 */
export function mapConfidenceToSourceAccuracy(
  confidence: string | null | undefined,
  cadExt: "dae" | "glb" | string | null | undefined,
): SourceAccuracy {
  const ext = String(cadExt ?? "").toLowerCase();
  if (ext === "dae") return "exact_cad";
  if (confidence === "stated") return "exact_cad";
  return "glb_mesh_estimate";
}

export type EstimatedCutSegment = {
  sourceName: string;
  lengthIn: number | null;
  profileHint: string | null;
  sourceAccuracy: SourceAccuracy;
  confidence: "stated" | "inferred" | "low";
};

/**
 * Lightweight cut-segment hints from GLB JSON names + meter bounds.
 * Always tagged `glb_mesh_estimate` — never presented as verified factory lengths.
 */
export function estimateCutSegmentsFromGlbInspect(
  inspect: GlbMeshInspect,
): EstimatedCutSegment[] {
  if (!inspect.valid) return [];
  const names = inspect.nodeNames.length > 0 ? inspect.nodeNames : inspect.meshNames;
  const boundsIn =
    inspect.boundsMeters != null
      ? Math.max(...inspect.boundsMeters.map(metersToInches))
      : null;
  return names.map((sourceName) => {
    const stated = sourceName.match(/(?:^|[-_])(\d+(?:\.\d+)?)(?:[-_](?:45|90)){0,2}$/i);
    const statedLength = stated ? Number(stated[1]) : null;
    const profileHint =
      sourceName.match(/\b(2X2|2X1|15X075|FB125|SQ2|SQ2X1)\b/i)?.[1]?.toUpperCase() ??
      null;
    const hasStated = statedLength != null && Number.isFinite(statedLength);
    return {
      sourceName,
      lengthIn: hasStated ? statedLength : boundsIn != null ? Number(boundsIn.toFixed(2)) : null,
      profileHint,
      sourceAccuracy: hasStated ? ("exact_cad" as const) : ("glb_mesh_estimate" as const),
      confidence: hasStated ? ("stated" as const) : ("inferred" as const),
    };
  });
}

export function summarizeSourceAccuracy(
  items: Array<{ sourceAccuracy?: SourceAccuracy | null }>,
): { exact_cad: number; glb_mesh_estimate: number } {
  let exact_cad = 0;
  let glb_mesh_estimate = 0;
  for (const item of items) {
    if (item.sourceAccuracy === "exact_cad") exact_cad += 1;
    else if (item.sourceAccuracy === "glb_mesh_estimate") glb_mesh_estimate += 1;
  }
  return { exact_cad, glb_mesh_estimate };
}

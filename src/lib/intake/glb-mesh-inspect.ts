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

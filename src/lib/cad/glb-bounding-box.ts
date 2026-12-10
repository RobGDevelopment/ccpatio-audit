/**
 * In-browser / Node GLB (binary glTF) world-space bounding box → inches.
 * Zero npm deps. Parses JSON chunk + POSITION accessor min/max with node TRS.
 */

import { metersToRoundedInches } from "@/lib/cad/human-cad-filename";

export type GlbBoundsInches = {
  widthIn: number;
  depthIn: number;
  heightIn: number;
  /** Raw meters before rounding (debug). */
  meters: { x: number; y: number; z: number };
};

type Vec3 = [number, number, number];
type Mat4 = number[]; // column-major 16

const IDENTITY: Mat4 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

function mulMat4(a: Mat4, b: Mat4): Mat4 {
  const out = new Array(16).fill(0) as number[];
  for (let c = 0; c < 4; c++) {
    for (let r = 0; r < 4; r++) {
      out[c * 4 + r] =
        a[0 * 4 + r]! * b[c * 4 + 0]! +
        a[1 * 4 + r]! * b[c * 4 + 1]! +
        a[2 * 4 + r]! * b[c * 4 + 2]! +
        a[3 * 4 + r]! * b[c * 4 + 3]!;
    }
  }
  return out;
}

function translationMat(t: number[]): Mat4 {
  const m = IDENTITY.slice() as Mat4;
  m[12] = t[0] ?? 0;
  m[13] = t[1] ?? 0;
  m[14] = t[2] ?? 0;
  return m;
}

function scaleMat(s: number[]): Mat4 {
  const m = IDENTITY.slice() as Mat4;
  m[0] = s[0] ?? 1;
  m[5] = s[1] ?? 1;
  m[10] = s[2] ?? 1;
  return m;
}

/** Quaternion [x,y,z,w] → rotation matrix. */
function quatMat(q: number[]): Mat4 {
  const x = q[0] ?? 0;
  const y = q[1] ?? 0;
  const z = q[2] ?? 0;
  const w = q[3] ?? 1;
  const x2 = x + x;
  const y2 = y + y;
  const z2 = z + z;
  const xx = x * x2;
  const xy = x * y2;
  const xz = x * z2;
  const yy = y * y2;
  const yz = y * z2;
  const zz = z * z2;
  const wx = w * x2;
  const wy = w * y2;
  const wz = w * z2;
  return [
    1 - (yy + zz),
    xy + wz,
    xz - wy,
    0,
    xy - wz,
    1 - (xx + zz),
    yz + wx,
    0,
    xz + wy,
    yz - wx,
    1 - (xx + yy),
    0,
    0,
    0,
    0,
    1,
  ];
}

function nodeLocalMatrix(node: {
  matrix?: number[];
  translation?: number[];
  rotation?: number[];
  scale?: number[];
}): Mat4 {
  if (node.matrix && node.matrix.length === 16) {
    return node.matrix.slice() as Mat4;
  }
  let m = IDENTITY.slice() as Mat4;
  if (node.translation) m = mulMat4(m, translationMat(node.translation));
  if (node.rotation) m = mulMat4(m, quatMat(node.rotation));
  if (node.scale) m = mulMat4(m, scaleMat(node.scale));
  return m;
}

function transformPoint(m: Mat4, p: Vec3): Vec3 {
  const x = p[0];
  const y = p[1];
  const z = p[2];
  const w = m[3]! * x + m[7]! * y + m[11]! * z + m[15]!;
  const invW = Math.abs(w) > 1e-12 ? 1 / w : 1;
  return [
    (m[0]! * x + m[4]! * y + m[8]! * z + m[12]!) * invW,
    (m[1]! * x + m[5]! * y + m[9]! * z + m[13]!) * invW,
    (m[2]! * x + m[6]! * y + m[10]! * z + m[14]!) * invW,
  ];
}

type GltfJson = {
  scenes?: Array<{ nodes?: number[] }>;
  scene?: number;
  nodes?: Array<{
    children?: number[];
    mesh?: number;
    matrix?: number[];
    translation?: number[];
    rotation?: number[];
    scale?: number[];
  }>;
  meshes?: Array<{
    primitives?: Array<{ attributes?: { POSITION?: number } }>;
  }>;
  accessors?: Array<{
    min?: number[];
    max?: number[];
    type?: string;
  }>;
};

function readGlbJsonChunk(bytes: Uint8Array): GltfJson {
  if (bytes.byteLength < 12) {
    throw new Error("GLB too short for header");
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const magic = view.getUint32(0, true);
  if (magic !== 0x46546c67) {
    throw new Error("Not a GLB file (missing glTF magic)");
  }
  const version = view.getUint32(4, true);
  if (version !== 2) {
    throw new Error(`Unsupported GLB version ${version} (need 2)`);
  }
  let offset = 12;
  while (offset + 8 <= bytes.byteLength) {
    const chunkLength = view.getUint32(offset, true);
    const chunkType = view.getUint32(offset + 4, true);
    offset += 8;
    if (offset + chunkLength > bytes.byteLength) {
      throw new Error("GLB chunk overruns file");
    }
    // 0x4E4F534A = JSON
    if (chunkType === 0x4e4f534a) {
      const text = new TextDecoder("utf-8").decode(
        bytes.subarray(offset, offset + chunkLength),
      );
      return JSON.parse(text) as GltfJson;
    }
    offset += chunkLength;
  }
  throw new Error("GLB has no JSON chunk");
}

function expandCorners(min: Vec3, max: Vec3): Vec3[] {
  const corners: Vec3[] = [];
  for (const x of [min[0], max[0]]) {
    for (const y of [min[1], max[1]]) {
      for (const z of [min[2], max[2]]) {
        corners.push([x, y, z]);
      }
    }
  }
  return corners;
}

/**
 * Compute world AABB across scene meshes using accessor min/max + node transforms.
 * glTF Y-up: width=X, height=Y, depth=Z (storefront W×D×H).
 */
export function computeGlbBoundingBoxInches(
  bytes: Uint8Array | ArrayBuffer,
): GlbBoundsInches {
  const u8 =
    bytes instanceof Uint8Array
      ? bytes
      : new Uint8Array(bytes);
  const gltf = readGlbJsonChunk(u8);
  const nodes = gltf.nodes ?? [];
  const meshes = gltf.meshes ?? [];
  const accessors = gltf.accessors ?? [];

  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  let hit = false;

  const worldOf = new Map<number, Mat4>();

  function worldMatrix(index: number, parent: Mat4): Mat4 {
    if (worldOf.has(index)) return worldOf.get(index)!;
    const node = nodes[index];
    if (!node) return parent;
    const local = nodeLocalMatrix(node);
    const world = mulMat4(parent, local);
    worldOf.set(index, world);
    for (const child of node.children ?? []) {
      worldMatrix(child, world);
    }
    return world;
  }

  const sceneIndex = gltf.scene ?? 0;
  const rootNodes = gltf.scenes?.[sceneIndex]?.nodes ?? nodes.map((_, i) => i);
  for (const root of rootNodes) {
    worldMatrix(root, IDENTITY.slice() as Mat4);
  }
  // Orphan nodes (no scene) still contribute if they have meshes
  for (let i = 0; i < nodes.length; i++) {
    if (!worldOf.has(i)) worldMatrix(i, IDENTITY.slice() as Mat4);
  }

  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i]!;
    if (node.mesh == null) continue;
    const mesh = meshes[node.mesh];
    if (!mesh?.primitives?.length) continue;
    const world = worldOf.get(i) ?? (IDENTITY.slice() as Mat4);
    for (const prim of mesh.primitives) {
      const posIdx = prim.attributes?.POSITION;
      if (posIdx == null) continue;
      const accessor = accessors[posIdx];
      if (!accessor?.min || !accessor?.max || accessor.min.length < 3 || accessor.max.length < 3) {
        continue;
      }
      const amin: Vec3 = [
        Number(accessor.min[0]),
        Number(accessor.min[1]),
        Number(accessor.min[2]),
      ];
      const amax: Vec3 = [
        Number(accessor.max[0]),
        Number(accessor.max[1]),
        Number(accessor.max[2]),
      ];
      for (const corner of expandCorners(amin, amax)) {
        const [x, y, z] = transformPoint(world, corner);
        minX = Math.min(minX, x);
        minY = Math.min(minY, y);
        minZ = Math.min(minZ, z);
        maxX = Math.max(maxX, x);
        maxY = Math.max(maxY, y);
        maxZ = Math.max(maxZ, z);
        hit = true;
      }
    }
  }

  if (!hit || !Number.isFinite(minX)) {
    throw new Error("GLB has no mesh POSITION min/max to bound");
  }

  const metersX = Math.abs(maxX - minX);
  const metersY = Math.abs(maxY - minY);
  const metersZ = Math.abs(maxZ - minZ);

  return {
    widthIn: metersToRoundedInches(metersX),
    depthIn: metersToRoundedInches(metersZ),
    heightIn: metersToRoundedInches(metersY),
    meters: { x: metersX, y: metersY, z: metersZ },
  };
}

/** Async helper for File / Blob in browser or Node. */
export async function computeGlbBoundingBoxFromBlob(
  file: Blob,
): Promise<GlbBoundsInches> {
  const buf = await file.arrayBuffer();
  return computeGlbBoundingBoxInches(new Uint8Array(buf));
}

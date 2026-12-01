/**
 * Collada (.dae) weldment extractor — Phase A.
 * Row-major COLLADA matrices (tx=m[3], ty=m[7], tz=m[11]), library_nodes,
 * area-weighted face-normal measurement, stock snap (±1/32), ordered classification.
 */
import fs from "node:fs";
import path from "node:path";
import * as cheerio from "cheerio";
import type { ProfileCode, WalkerExport, WalkerStick } from "./types";
import { resolveProfile } from "./parse-component-name";
import {
  mapConfidenceToSourceAccuracy,
  type SourceAccuracy,
} from "@/lib/intake/glb-mesh-inspect";
import {
  snapSection,
  STOCK_SNAP_TOL_IN,
  type SectionSnap,
} from "@/lib/obj-cutlist/profile-crosswalk";

type Vec3 = [number, number, number];
type Mat4 = [
  number, number, number, number,
  number, number, number, number,
  number, number, number, number,
  number, number, number, number,
];

export type PartClass =
  | "manifest_tag"
  | "material_match"
  | "plate"
  | "stick"
  | "hardware"
  | "organic_cushion"
  | "unknown_review";

export type MeasurementProvenance = "exact_cad" | "inferred" | "needs_review";

export type InstanceHit = {
  nodeName: string;
  nodeId: string;
  geometryId: string;
  localSize: Vec3;
  scaledSize: Vec3;
  scale: Vec3;
  path: string[];
  mirrored: boolean;
  nonUniformScale: boolean;
  partClass: PartClass;
  classReason: string;
  longPointIn: number | null;
  shortPointIn: number | null;
  miterDegA: number | null;
  miterDegB: number | null;
  sectionMajorIn: number | null;
  sectionMinorIn: number | null;
  stockSnap: SectionSnap | null;
  provenance: MeasurementProvenance;
  faceCount: number;
};

export type TubeRollup = {
  profile: string;
  profileCode: ProfileCode;
  length: number;
  qty: number;
  shortAxes: [number, number];
  nodeSamples: string[];
  sourceAccuracy: SourceAccuracy;
  partClass: PartClass;
  provenance: MeasurementProvenance;
};

export type DaeCutListLine = {
  profile: string;
  profileCode: ProfileCode;
  lengthIn: number;
  qtyEa: number;
  sourceName: string;
  confidence: "stated" | "inferred" | "low";
  sourceAccuracy: SourceAccuracy;
};

export type DaeShopBuildPlanStep = {
  sequence: number;
  title: string;
  detail: string;
  sourceAccuracy: SourceAccuracy;
};

export type CadDimensionGate = {
  allowed: boolean;
  reason: string | null;
  lengthIn: number | null;
  depthIn: number | null;
  heightIn: number | null;
  filenameTokens: { w: number; d: number } | null;
  envelopeMatch: boolean;
  widthDepthSwap: boolean;
  mirrored: boolean;
  nonUniformScale: boolean;
  reviewFlags: string[];
};

export type ParseDaeResult = {
  unit: string;
  upAxis: string;
  geometries: number;
  instances: number;
  hits: InstanceHit[];
  rollup: TubeRollup[];
  draft: Array<{
    profile: string;
    length: number;
    qty: number;
    sourceAccuracy: SourceAccuracy;
  }>;
  cutList: DaeCutListLine[];
  buildPlan: DaeShopBuildPlanStep[];
  walker: WalkerExport;
  dimensionGate: CadDimensionGate;
  reviewQueue: Array<{
    nodeName: string;
    partClass: PartClass;
    reason: string;
  }>;
};

const IDENTITY: Mat4 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
const EPS = 1e-12;
const NON_UNIFORM_SCALE_RATIO = 1.001; // >0.1% singular-value spread
const ENVELOPE_TOL_IN = 0.5;
const PLATE_THICK_MIN = 0.3;
const PLATE_THICK_MAX = 1.25;
const MAX_STICK_SECTION_IN = 4.5;
const MIN_STICK_ASPECT = 4;
const HARDWARE_MAX_IN = 3;
const ORGANIC_FILL_RATIO = 0.9;

type MeshGeom = {
  positions: number[];
  triangles: number[]; // flat vertex indices into positions (xyz triplets)
  size: Vec3;
};

type MeasuredMember = {
  axis: Vec3;
  u: Vec3;
  v: Vec3;
  eigenvalues: Vec3;
  longPointIn: number;
  shortPointIn: number;
  sectionMajorIn: number;
  sectionMinorIn: number;
  miterDegA: number;
  miterDegB: number;
  volume: number;
  obbVolume: number;
  faceCount: number;
};

function parseMatrix(text: string | undefined): Mat4 {
  if (!text?.trim()) return [...IDENTITY];
  const nums = text
    .trim()
    .split(/\s+/)
    .map(Number)
    .filter((n) => Number.isFinite(n));
  if (nums.length !== 16) return [...IDENTITY];
  return nums as Mat4;
}

/** Row-major 4×4 multiply (COLLADA / float64). */
function mulMat(a: Mat4, b: Mat4): Mat4 {
  const out = new Array(16).fill(0) as number[];
  for (let r = 0; r < 4; r++) {
    for (let c = 0; c < 4; c++) {
      out[r * 4 + c] =
        a[r * 4 + 0]! * b[0 * 4 + c]! +
        a[r * 4 + 1]! * b[1 * 4 + c]! +
        a[r * 4 + 2]! * b[2 * 4 + c]! +
        a[r * 4 + 3]! * b[3 * 4 + c]!;
    }
  }
  return out as Mat4;
}

/** Transform point with row-major COLLADA matrix (translation at m[3], m[7], m[11]). */
export function transformPointRowMajor(m: Mat4, p: Vec3): Vec3 {
  const x = p[0];
  const y = p[1];
  const z = p[2];
  return [
    m[0]! * x + m[1]! * y + m[2]! * z + m[3]!,
    m[4]! * x + m[5]! * y + m[6]! * z + m[7]!,
    m[8]! * x + m[9]! * y + m[10]! * z + m[11]!,
  ];
}

function matScaleColumns(m: Mat4): Vec3 {
  const sx = Math.hypot(m[0]!, m[4]!, m[8]!);
  const sy = Math.hypot(m[1]!, m[5]!, m[9]!);
  const sz = Math.hypot(m[2]!, m[6]!, m[10]!);
  return [sx > EPS ? sx : 1, sy > EPS ? sy : 1, sz > EPS ? sz : 1];
}

function det3FromMat4(m: Mat4): number {
  const a = m[0]!, b = m[1]!, c = m[2]!;
  const d = m[4]!, e = m[5]!, f = m[6]!;
  const g = m[8]!, h = m[9]!, i = m[10]!;
  return a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g);
}

function transformFlags(m: Mat4): { mirrored: boolean; nonUniformScale: boolean; scale: Vec3 } {
  const scale = matScaleColumns(m);
  const sorted = [...scale].sort((a, b) => a - b) as Vec3;
  const ratio = sorted[0]! > EPS ? sorted[2]! / sorted[0]! : 1;
  return {
    mirrored: det3FromMat4(m) < 0,
    nonUniformScale: ratio > NON_UNIFORM_SCALE_RATIO,
    scale,
  };
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function aabbFromPositions(values: number[]): Vec3 | null {
  if (values.length < 9 || values.length % 3 !== 0) return null;
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0; i < values.length; i += 3) {
    const x = values[i]!, y = values[i + 1]!, z = values[i + 2]!;
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    minZ = Math.min(minZ, z);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
    maxZ = Math.max(maxZ, z);
  }
  return [maxX - minX, maxY - minY, maxZ - minZ];
}

function cross(a: Vec3, b: Vec3): Vec3 {
  return [
    a[1]! * b[2]! - a[2]! * b[1]!,
    a[2]! * b[0]! - a[0]! * b[2]!,
    a[0]! * b[1]! - a[1]! * b[0]!,
  ];
}

function dot(a: Vec3, b: Vec3): number {
  return a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!;
}

function sub(a: Vec3, b: Vec3): Vec3 {
  return [a[0]! - b[0]!, a[1]! - b[1]!, a[2]! - b[2]!];
}

function norm(a: Vec3): number {
  return Math.hypot(a[0]!, a[1]!, a[2]!);
}

function normalize(a: Vec3): Vec3 {
  const n = norm(a);
  if (n < EPS) return [0, 0, 1];
  return [a[0]! / n, a[1]! / n, a[2]! / n];
}

function parseFloatList(text: string): number[] {
  return text
    .trim()
    .split(/\s+/)
    .map(Number)
    .filter((n) => Number.isFinite(n));
}

function resolveSourceFloats(
  $: cheerio.CheerioAPI,
  sourceUrl: string,
): number[] {
  const id = sourceUrl.replace(/^#/, "");
  const byAttr = $(`[id="${id}"]`).first();
  if (byAttr.length) {
    const direct = byAttr.is("float_array")
      ? byAttr.text()
      : byAttr.find("float_array").first().text();
    return parseFloatList(direct);
  }
  return [];
}

function loadGeometries($: cheerio.CheerioAPI): Map<string, MeshGeom> {
  const map = new Map<string, MeshGeom>();
  $("library_geometries geometry").each((_, el) => {
    const id = $(el).attr("id");
    if (!id) return;
    const $geo = $(el);

    let positions: number[] = [];
    const vertices = $geo.find("vertices").first();
    const posInput = vertices.find('input[semantic="POSITION"]').first();
    const posSource = posInput.attr("source");
    if (posSource) {
      positions = resolveSourceFloats($, posSource);
    }
    if (positions.length < 9) {
      positions = parseFloatList($geo.find("float_array").first().text());
    }
    const size = aabbFromPositions(positions);
    if (!size) return;

    const triangles: number[] = [];
    $geo.find("triangles").each((__, triEl) => {
      const $tri = $(triEl);
      const inputs = $tri.find("input").toArray();
      let maxOffset = 0;
      let vertexOffset = 0;
      for (const inp of inputs) {
        const offset = Number($(inp).attr("offset") || 0);
        maxOffset = Math.max(maxOffset, offset);
        const semantic = ($(inp).attr("semantic") || "").toUpperCase();
        if (semantic === "VERTEX") vertexOffset = offset;
      }
      const stride = maxOffset + 1;
      const idx = parseFloatList($tri.find("p").first().text()).map((n) => Math.trunc(n));
      for (let i = 0; i + stride * 3 - 1 < idx.length; i += stride * 3) {
        const i0 = idx[i + vertexOffset]!;
        const i1 = idx[i + stride + vertexOffset]!;
        const i2 = idx[i + stride * 2 + vertexOffset]!;
        triangles.push(i0, i1, i2);
      }
    });

    // polylist fallback (triangulate fan)
    $geo.find("polylist").each((__, polyEl) => {
      const $poly = $(polyEl);
      const inputs = $poly.find("input").toArray();
      let maxOffset = 0;
      let vertexOffset = 0;
      for (const inp of inputs) {
        const offset = Number($(inp).attr("offset") || 0);
        maxOffset = Math.max(maxOffset, offset);
        const semantic = ($(inp).attr("semantic") || "").toUpperCase();
        if (semantic === "VERTEX") vertexOffset = offset;
      }
      const stride = maxOffset + 1;
      const vcounts = parseFloatList($poly.find("vcount").first().text()).map((n) => Math.trunc(n));
      const idx = parseFloatList($poly.find("p").first().text()).map((n) => Math.trunc(n));
      let cursor = 0;
      for (const vc of vcounts) {
        const face: number[] = [];
        for (let v = 0; v < vc; v++) {
          face.push(idx[cursor + v * stride + vertexOffset]!);
        }
        cursor += vc * stride;
        for (let t = 1; t + 1 < face.length; t++) {
          triangles.push(face[0]!, face[t]!, face[t + 1]!);
        }
      }
    });

    // If no indexed triangles, synthesize a degenerate-safe empty list;
    // measurement will fall back to AABB extents.
    map.set(id, { positions, triangles, size });
  });
  return map;
}

/**
 * Symmetric 3×3 Jacobi eigendecomposition.
 * Matrix laid out [[xx,xy,xz],[xy,yy,yz],[xz,yz,zz]].
 * Returns eigenvalues ascending and corresponding eigenvectors.
 */
export function eigenSym3(m: [
  [number, number, number],
  [number, number, number],
  [number, number, number],
]): { values: Vec3; vectors: [Vec3, Vec3, Vec3] } {
  const a = [
    [m[0][0], m[0][1], m[0][2]],
    [m[1][0], m[1][1], m[1][2]],
    [m[2][0], m[2][1], m[2][2]],
  ];
  const v = [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ];

  for (let iter = 0; iter < 32; iter++) {
    let p = 0, q = 1;
    let max = Math.abs(a[0]![1]!);
    if (Math.abs(a[0]![2]!) > max) {
      max = Math.abs(a[0]![2]!);
      p = 0;
      q = 2;
    }
    if (Math.abs(a[1]![2]!) > max) {
      max = Math.abs(a[1]![2]!);
      p = 1;
      q = 2;
    }
    if (max < 1e-14) break;

    const app = a[p]![p]!;
    const aqq = a[q]![q]!;
    const apq = a[p]![q]!;
    const phi = 0.5 * Math.atan2(2 * apq, aqq - app);
    const c = Math.cos(phi);
    const s = Math.sin(phi);

    for (let i = 0; i < 3; i++) {
      const aip = a[i]![p]!;
      const aiq = a[i]![q]!;
      a[i]![p] = c * aip - s * aiq;
      a[i]![q] = s * aip + c * aiq;
    }
    for (let i = 0; i < 3; i++) {
      const api = a[p]![i]!;
      const aqi = a[q]![i]!;
      a[p]![i] = c * api - s * aqi;
      a[q]![i] = s * api + c * aqi;
    }
    a[p]![q] = 0;
    a[q]![p] = 0;

    for (let i = 0; i < 3; i++) {
      const vip = v[i]![p]!;
      const viq = v[i]![q]!;
      v[i]![p] = c * vip - s * viq;
      v[i]![q] = s * vip + c * viq;
    }
  }

  const vals: Array<{ value: number; vec: Vec3 }> = [0, 1, 2].map((i) => ({
    value: a[i]![i]!,
    vec: normalize([v[0]![i]!, v[1]![i]!, v[2]![i]!]),
  }));
  vals.sort((x, y) => x.value - y.value);
  return {
    values: [vals[0]!.value, vals[1]!.value, vals[2]!.value],
    vectors: [vals[0]!.vec, vals[1]!.vec, vals[2]!.vec],
  };
}

function triangleAreaNormal(a: Vec3, b: Vec3, c: Vec3): { area: number; normal: Vec3 } {
  const n = cross(sub(b, a), sub(c, a));
  const len = norm(n);
  if (len < EPS) return { area: 0, normal: [0, 0, 1] };
  return { area: 0.5 * len, normal: [n[0]! / len, n[1]! / len, n[2]! / len] };
}

/**
 * Area-weighted face-normal eigendecomposition → member axis + section + long/short point.
 * Independent of triangulation noise and world rotation (handles 45° angled rails).
 */
export function measureByFaceNormals(
  worldPositions: Vec3[],
  triangles: Array<[number, number, number]>,
  flipWinding: boolean,
): MeasuredMember | null {
  if (worldPositions.length < 3) return null;

  let xx = 0, xy = 0, xz = 0, yy = 0, yz = 0, zz = 0;
  let totalArea = 0;
  let volumeAcc = 0;
  const faceCount = triangles.length;

  for (const tri of triangles) {
    let ia = tri[0], ib = tri[1], ic = tri[2];
    if (flipWinding) {
      const tmp = ib;
      ib = ic;
      ic = tmp;
    }
    const a = worldPositions[ia];
    const b = worldPositions[ib];
    const c = worldPositions[ic];
    if (!a || !b || !c) continue;
    const { area, normal: n } = triangleAreaNormal(a, b, c);
    if (area < EPS) continue;
    totalArea += area;
    xx += area * n[0]! * n[0]!;
    xy += area * n[0]! * n[1]!;
    xz += area * n[0]! * n[2]!;
    yy += area * n[1]! * n[1]!;
    yz += area * n[1]! * n[2]!;
    zz += area * n[2]! * n[2]!;
    // signed tet volume vs origin for fill ratio
    volumeAcc += dot(a, cross(b, c)) / 6;
  }

  if (totalArea < EPS) {
    // AABB fallback when mesh has no usable triangles
    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    for (const p of worldPositions) {
      minX = Math.min(minX, p[0]!);
      minY = Math.min(minY, p[1]!);
      minZ = Math.min(minZ, p[2]!);
      maxX = Math.max(maxX, p[0]!);
      maxY = Math.max(maxY, p[1]!);
      maxZ = Math.max(maxZ, p[2]!);
    }
    const extents: Vec3 = [maxX - minX, maxY - minY, maxZ - minZ];
    const order = [0, 1, 2].sort((i, j) => extents[j]! - extents[i]!) as [number, number, number];
    const axis: Vec3 = [0, 0, 0];
    axis[order[0]!] = 1;
    const u: Vec3 = [0, 0, 0];
    u[order[1]!] = 1;
    const v: Vec3 = [0, 0, 0];
    v[order[2]!] = 1;
    const longPointIn = extents[order[0]!]!;
    const sectionMajorIn = extents[order[1]!]!;
    const sectionMinorIn = extents[order[2]!]!;
    return {
      axis,
      u,
      v,
      eigenvalues: [0, sectionMinorIn, sectionMajorIn],
      longPointIn,
      shortPointIn: longPointIn,
      sectionMajorIn,
      sectionMinorIn,
      miterDegA: 90,
      miterDegB: 90,
      volume: Math.abs(extents[0]! * extents[1]! * extents[2]!),
      obbVolume: Math.abs(extents[0]! * extents[1]! * extents[2]!),
      faceCount,
    };
  }

  const { values, vectors } = eigenSym3([
    [xx, xy, xz],
    [xy, yy, yz],
    [xz, yz, zz],
  ]);

  // Smallest eigenvalue → member axis (end faces contribute little area).
  const axis = vectors[0]!;
  const u = vectors[2]!;
  const v = vectors[1]!;

  let minA = Infinity, maxA = -Infinity;
  let minU = Infinity, maxU = -Infinity;
  let minV = Infinity, maxV = -Infinity;
  for (const p of worldPositions) {
    const pa = dot(p, axis);
    const pu = dot(p, u);
    const pv = dot(p, v);
    minA = Math.min(minA, pa);
    maxA = Math.max(maxA, pa);
    minU = Math.min(minU, pu);
    maxU = Math.max(maxU, pu);
    minV = Math.min(minV, pv);
    maxV = Math.max(maxV, pv);
  }

  const longPointIn = maxA - minA;
  const sectionU = maxU - minU;
  const sectionV = maxV - minV;
  const sectionMajorIn = Math.max(sectionU, sectionV);
  const sectionMinorIn = Math.min(sectionU, sectionV);

  // End-face miter: cluster triangle normals near ±axis and measure obliquity.
  const endNormals: Vec3[] = [];
  for (const tri of triangles) {
    let ia = tri[0], ib = tri[1], ic = tri[2];
    if (flipWinding) {
      const tmp = ib;
      ib = ic;
      ic = tmp;
    }
    const a = worldPositions[ia];
    const b = worldPositions[ib];
    const c = worldPositions[ic];
    if (!a || !b || !c) continue;
    const { area, normal: n } = triangleAreaNormal(a, b, c);
    if (area < EPS) continue;
    const align = Math.abs(dot(n, axis));
    if (align > 0.55) endNormals.push(n);
  }

  function miterFromNormal(n: Vec3): number {
    const align = Math.min(1, Math.abs(dot(n, axis)));
    const deg = (Math.acos(align) * 180) / Math.PI;
    if (Math.abs(deg - 45) <= 8) return 45;
    if (deg <= 12) return 90;
    return round2(deg);
  }

  let miterDegA = 90;
  let miterDegB = 90;
  if (endNormals.length >= 1) miterDegA = miterFromNormal(endNormals[0]!);
  if (endNormals.length >= 2) miterDegB = miterFromNormal(endNormals[endNormals.length - 1]!);

  // Short point: axial span of the "inner" corners (exclude the long-point tips).
  // Approximate via long − Σ section·tan(90−miter) for 45° → section width per end.
  let shortPointIn = longPointIn;
  const profileW = sectionMajorIn;
  if (miterDegA === 45) shortPointIn -= profileW;
  if (miterDegB === 45) shortPointIn -= profileW;
  if (shortPointIn < sectionMajorIn) shortPointIn = longPointIn;

  const obbVolume = Math.max(longPointIn, EPS) * Math.max(sectionU, EPS) * Math.max(sectionV, EPS);

  return {
    axis,
    u,
    v,
    eigenvalues: values,
    longPointIn,
    shortPointIn: Math.max(shortPointIn, 0),
    sectionMajorIn,
    sectionMinorIn,
    miterDegA,
    miterDegB,
    volume: Math.abs(volumeAcc),
    obbVolume,
    faceCount,
  };
}

function stockToProfileCode(stockCode: string): ProfileCode {
  if (stockCode === "SQ2-16") return "SQ2-16";
  if (stockCode === "SQ2x1-16" || stockCode === "RT2x1-16") return "SQ2x1-16";
  if (stockCode === "RT1.5x0.75-16") return "RT1.5x0.75-16";
  if (/^FB/i.test(stockCode) && /0\.125|1\/8/.test(stockCode)) return "FB0.125x1.5";
  if (stockCode === "FB1.5x0.125" || stockCode === "FB0.125x1.5") return "FB0.125x1.5";
  return "UNKNOWN";
}

function formatProfileLabel(major: number, minor: number): string {
  const fmt = (n: number) => {
    if (Math.abs(n - Math.round(n)) < 1e-6) return String(Math.round(n));
    return String(round2(n));
  };
  return `${fmt(Math.max(major, minor))}x${fmt(Math.min(major, minor))}`;
}

/**
 * Ordered classification cascade with reason codes.
 * Waterfall shells (e.g. 96×28×30) must not emit as exact_cad cut sticks.
 */
export function classifyPart(input: {
  nodeName: string;
  materialName?: string | null;
  tagOrRole?: string | null;
  measured: MeasuredMember | null;
  localSize: Vec3;
}): { partClass: PartClass; reason: string } {
  const name = input.nodeName.toLowerCase();
  const tag = (input.tagOrRole || "").toLowerCase();
  const material = (input.materialName || "").toLowerCase();

  if (/\b(leg|rail|stretcher|tube|stick|frame)\b/i.test(tag) || /\b(leg|rail|stretcher)\b/i.test(name)) {
    return { partClass: "manifest_tag", reason: "tag_or_role_stick" };
  }
  if (/\b(plate|shell|top|deck|waterfall)\b/i.test(tag) || /\b(shell|waterfall|plate|top)\b/i.test(name)) {
    return { partClass: "manifest_tag", reason: "tag_or_role_plate" };
  }

  if (/\b(sunbrella|cushion|foam|fabric|leather)\b/i.test(material) || /\bcushion\b/i.test(name)) {
    return { partClass: "material_match", reason: "material_organic_cushion" };
  }
  if (/\b(steel|aluminum|aluminium|metal|powder)\b/i.test(material)) {
    // continue — material alone does not finalize class
  }

  const m = input.measured;
  const size = m
    ? ([m.longPointIn, m.sectionMajorIn, m.sectionMinorIn] as Vec3)
    : ([...input.localSize].sort((a, b) => b - a) as Vec3);
  const [long, mid, short] = [...size].sort((a, b) => b - a) as Vec3;
  const maxDim = long;
  const minDim = short;

  if (m) {
    const [e0, e1, e2] = m.eigenvalues;
    const sum = Math.max(e0 + e1 + e2, EPS);
    const r0 = e0 / sum;
    const r1 = e1 / sum;
    // Plate: two near-zero eigenvalues, one dominant (large faces)
    if (r0 < 0.08 && r1 < 0.18 && e2 / sum > 0.7) {
      if (minDim >= PLATE_THICK_MIN && minDim <= PLATE_THICK_MAX) {
        return { partClass: "plate", reason: "two_near_zero_eigen_plate_thickness" };
      }
      // Large shell / waterfall envelope (e.g. 96×28×30) — still plate-like, not a cut stick
      if (mid > MAX_STICK_SECTION_IN && long > MAX_STICK_SECTION_IN) {
        return { partClass: "plate", reason: "shell_envelope_not_cut_stick" };
      }
    }
  }

  // Explicit shell envelope guard (AABB-sized waterfall tops)
  if (mid > MAX_STICK_SECTION_IN && long >= 20 && short >= PLATE_THICK_MIN && short <= 4) {
    return { partClass: "plate", reason: "shell_envelope_not_cut_stick" };
  }

  if (m) {
    const [e0] = m.eigenvalues;
    const sum = Math.max(m.eigenvalues[0]! + m.eigenvalues[1]! + m.eigenvalues[2]!, EPS);
    const oneNearZero = e0 / sum < 0.12;
    const section = Math.max(m.sectionMajorIn, m.sectionMinorIn);
    const aspect = section > EPS ? m.longPointIn / section : 0;
    if (oneNearZero && section <= MAX_STICK_SECTION_IN && aspect >= MIN_STICK_ASPECT) {
      return { partClass: "stick", reason: "one_near_zero_eigen_stick" };
    }
  } else if (long >= 10 && long / Math.max(mid, EPS) >= 2.5 && mid <= MAX_STICK_SECTION_IN) {
    return { partClass: "stick", reason: "aabb_aspect_stick" };
  }

  if (maxDim < HARDWARE_MAX_IN) {
    return { partClass: "hardware", reason: "max_dim_hardware" };
  }

  if (m && m.obbVolume > EPS && m.volume / m.obbVolume < ORGANIC_FILL_RATIO && m.faceCount > 40) {
    return { partClass: "organic_cushion", reason: "low_fill_high_faces" };
  }

  return { partClass: "unknown_review", reason: "unclassified_route_to_review" };
}

function shortAxesFromSnap(
  snap: SectionSnap,
  mid: number,
  short: number,
): [number, number] {
  if (!snap.flag && snap.profileCode !== "UNMAPPED") {
    if (snap.profileCode === "SQ2-16") return [2, 2];
    if (snap.profileCode === "SQ2x1-16") return [2, 1];
    if (snap.profileCode === "RT1.5x0.75-16") return [1.5, 0.75];
    if (snap.profileCode === "RT2x0.75-16") return [2, 0.75];
    if (snap.profileCode === "FB1.5x0.125" || snap.profileCode === "FB0.125x1.5") {
      return [1.5, 0.125];
    }
    if (snap.profileCode === "FB1x0.125") return [1, 0.125];
    if (snap.profileCode === "SQ1-16") return [1, 1];
  }
  return [round2(Math.max(mid, short)), round2(Math.min(mid, short))];
}

/** Legacy AABB classifier — now stock-snaps (no roundHalf). */
export function classifyExtrusion(size: Vec3): {
  profile: string;
  profileCode: ProfileCode;
  length: number;
  shortAxes: [number, number];
} | null {
  const sorted = [...size].sort((a, b) => b - a) as Vec3;
  const [long, mid, short] = sorted;
  if (long < 10) return null;
  if (long / mid < 2.5) return null;
  if (mid > MAX_STICK_SECTION_IN) return null;
  const snap = snapSection(mid, short, STOCK_SNAP_TOL_IN);
  const shortAxes = shortAxesFromSnap(snap, mid, short);
  const profile = formatProfileLabel(shortAxes[0], shortAxes[1]);
  let profileCode = stockToProfileCode(snap.profileCode);
  if (profileCode === "UNKNOWN") profileCode = resolveProfile(profile).profile;
  return {
    profile,
    profileCode,
    length: round2(long),
    shortAxes,
  };
}

function isCutStickClass(partClass: PartClass, reason: string): boolean {
  if (partClass === "stick") return true;
  if (partClass === "manifest_tag" && reason === "tag_or_role_stick") return true;
  return false;
}

export function rollupTubes(hits: InstanceHit[]): TubeRollup[] {
  const buckets = new Map<string, TubeRollup>();
  for (const hit of hits) {
    if (!isCutStickClass(hit.partClass, hit.classReason)) continue;
    if (hit.longPointIn == null || hit.sectionMajorIn == null || hit.sectionMinorIn == null) continue;
    if (hit.provenance === "needs_review") continue;

    const snap = hit.stockSnap ?? snapSection(hit.sectionMajorIn, hit.sectionMinorIn);
    const profileCode = stockToProfileCode(snap.profileCode);
    const shortAxes: [number, number] = snap.flag
      ? [round2(hit.sectionMajorIn), round2(hit.sectionMinorIn)]
      : (() => {
          if (snap.profileCode === "SQ2-16") return [2, 2];
          if (snap.profileCode === "SQ2x1-16") return [2, 1];
          if (snap.profileCode === "RT1.5x0.75-16") return [1.5, 0.75];
          if (snap.profileCode === "RT2x0.75-16") return [2, 0.75];
          if (snap.profileCode === "FB1.5x0.125") return [1.5, 0.125];
          if (snap.profileCode === "FB1x0.125") return [1, 0.125];
          return [round2(hit.sectionMajorIn), round2(hit.sectionMinorIn)];
        })();
    const profile = snap.flag ? formatProfileLabel(hit.sectionMajorIn, hit.sectionMinorIn) : formatProfileLabel(shortAxes[0], shortAxes[1]);
    const length = round2(hit.longPointIn);
    const key = `${profile}|${length}|${hit.provenance}`;
    const sourceAccuracy: SourceAccuracy =
      hit.provenance === "exact_cad" ? "exact_cad" : "glb_mesh_estimate";
    const existing = buckets.get(key);
    if (existing) {
      existing.qty += 1;
      if (existing.nodeSamples.length < 4) existing.nodeSamples.push(hit.nodeName);
    } else {
      buckets.set(key, {
        profile,
        profileCode: profileCode === "UNKNOWN" ? resolveProfile(profile).profile : profileCode,
        length,
        qty: 1,
        shortAxes,
        nodeSamples: [hit.nodeName],
        sourceAccuracy,
        partClass: hit.partClass,
        provenance: hit.provenance,
      });
    }
  }
  return [...buckets.values()].sort(
    (a, b) => b.length - a.length || a.profile.localeCompare(b.profile),
  );
}

export function extractDaeCutList(rollup: TubeRollup[]): DaeCutListLine[] {
  return rollup.map((r) => ({
    profile: r.profile,
    profileCode: r.profileCode,
    lengthIn: r.length,
    qtyEa: r.qty,
    sourceName: r.nodeSamples[0] ?? `${r.profile} ${r.length}"`,
    confidence: r.provenance === "exact_cad" ? ("stated" as const) : ("inferred" as const),
    sourceAccuracy:
      r.provenance === "exact_cad"
        ? "exact_cad"
        : mapConfidenceToSourceAccuracy("inferred", "glb"),
  }));
}

export function extractDaeShopBuildPlan(rollup: TubeRollup[]): DaeShopBuildPlanStep[] {
  const exact = rollup.filter((r) => r.provenance === "exact_cad").length;
  const accuracy: SourceAccuracy = exact === rollup.length && rollup.length > 0 ? "exact_cad" : "glb_mesh_estimate";
  const tubeQty = rollup.reduce((sum, r) => sum + r.qty, 0);
  const profiles = [...new Set(rollup.map((r) => r.profile))].join(", ") || "n/a";
  return [
    {
      sequence: 10,
      title: "Cut schedule",
      detail: `Cut ${tubeQty} tube segment(s) across profile(s) ${profiles} per CAD lengths (${exact} exact).`,
      sourceAccuracy: accuracy,
    },
    {
      sequence: 20,
      title: "Weld / assemble frame",
      detail: "Assemble weldment per Collada node hierarchy; mitres from face-normal measurement when available.",
      sourceAccuracy: accuracy,
    },
    {
      sequence: 30,
      title: "Finish & hardware notes",
      detail: "Powder / fabric / Dekton / hardware remain staged for factory review — no silent Katana or Woo publish.",
      sourceAccuracy: accuracy,
    },
  ];
}

function parseFilenameTokens(sourceLabel: string): { w: number; d: number } | null {
  const base = path.basename(sourceLabel);
  const m = base.match(/(\d+(?:\.\d+)?)[xX×](\d+(?:\.\d+)?)/);
  if (!m) return null;
  const w = Number(m[1]);
  const d = Number(m[2]);
  if (!Number.isFinite(w) || !Number.isFinite(d)) return null;
  return { w, d };
}

/**
 * Gate catalog dimension writes — mirrored / non-uniform / envelope mismatch → review.
 */
export function evaluateCadDimensionGate(input: {
  overall: { lengthIn: number | null; depthIn: number | null; heightIn: number | null };
  sourceLabel: string;
  hits: InstanceHit[];
}): CadDimensionGate {
  const { overall, sourceLabel, hits } = input;
  const reviewFlags: string[] = [];
  const mirrored = hits.some((h) => h.mirrored);
  const nonUniformScale = hits.some((h) => h.nonUniformScale);
  if (mirrored) reviewFlags.push("mirrored_transform");
  if (nonUniformScale) reviewFlags.push("non_uniform_scale");

  const filenameTokens = parseFilenameTokens(sourceLabel);
  const l = overall.lengthIn;
  const d = overall.depthIn;
  const h = overall.heightIn;

  if (l == null || d == null || h == null) {
    return {
      allowed: false,
      reason: "missing_overall_dimensions",
      lengthIn: l,
      depthIn: d,
      heightIn: h,
      filenameTokens,
      envelopeMatch: false,
      widthDepthSwap: false,
      mirrored,
      nonUniformScale,
      reviewFlags: [...reviewFlags, "missing_overall_dimensions"],
    };
  }

  let envelopeMatch = true;
  let widthDepthSwap = false;
  if (filenameTokens) {
    const direct =
      Math.abs(l - filenameTokens.w) <= ENVELOPE_TOL_IN &&
      Math.abs(d - filenameTokens.d) <= ENVELOPE_TOL_IN;
    const swapped =
      Math.abs(l - filenameTokens.d) <= ENVELOPE_TOL_IN &&
      Math.abs(d - filenameTokens.w) <= ENVELOPE_TOL_IN;
    if (direct) {
      envelopeMatch = true;
    } else if (swapped) {
      envelopeMatch = false;
      widthDepthSwap = true;
      reviewFlags.push("width_depth_swap");
    } else {
      envelopeMatch = false;
      reviewFlags.push("envelope_mismatch");
    }
  } else {
    reviewFlags.push("no_filename_dimension_tokens");
    envelopeMatch = false;
  }

  // Overall AABB writes are gated on transform integrity + filename envelope.
  // Per-part unknown_review belongs in the cut-list review queue, not the
  // finished_goods_catalog L/D/H write (as long as envelope matches).
  if (hits.length === 0) {
    reviewFlags.push("unverified_parse");
  }

  const blocked =
    mirrored ||
    nonUniformScale ||
    !envelopeMatch ||
    reviewFlags.includes("unverified_parse");

  return {
    allowed: !blocked,
    reason: blocked ? reviewFlags[0] ?? "gated" : null,
    lengthIn: round2(l),
    depthIn: round2(d),
    heightIn: round2(h),
    filenameTokens,
    envelopeMatch,
    widthDepthSwap,
    mirrored,
    nonUniformScale,
    reviewFlags,
  };
}

function toWalkerExport(
  sourceLabel: string,
  hits: InstanceHit[],
  rollup: TubeRollup[],
  unitName: string,
  overall: { lengthIn: number | null; depthIn: number | null; heightIn: number | null },
  gate: CadDimensionGate,
): WalkerExport {
  const sticks: WalkerStick[] = [];
  for (const hit of hits) {
    if (!isCutStickClass(hit.partClass, hit.classReason)) continue;
    if (hit.longPointIn == null) continue;
    const length = round2(hit.longPointIn);
    const profileCode =
      hit.stockSnap && !hit.stockSnap.flag
        ? stockToProfileCode(hit.stockSnap.profileCode)
        : resolveProfile(
            formatProfileLabel(hit.sectionMajorIn ?? 2, hit.sectionMinorIn ?? 2),
          ).profile;
    const endA = hit.miterDegA === 45 ? 45 : 90;
    const endB = hit.miterDegB === 45 ? 45 : 90;
    sticks.push({
      definitionName: `${hit.nodeName} ${formatProfileLabel(hit.sectionMajorIn ?? 0, hit.sectionMinorIn ?? 0)} ${length}" ${endA} ${endB}`,
      parentAsmName: hit.path.length >= 2 ? hit.path[hit.path.length - 2]! : null,
      instanceCount: 1,
      nameLengthIn: length,
      obbLengthIn: length,
      endA,
      endB,
      profile: profileCode,
      profileWidthIn: hit.sectionMajorIn ?? 2,
      materialName: null,
      confidence: hit.provenance === "exact_cad" ? "stated" : "inferred",
    });
  }

  const byDef = new Map<string, WalkerStick>();
  for (const stick of sticks) {
    const key = `${stick.definitionName}|${stick.parentAsmName ?? ""}`;
    const prev = byDef.get(key);
    if (prev) prev.instanceCount += 1;
    else byDef.set(key, { ...stick });
  }

  const flags = [
    "option_b_dae_face_normal",
    `collada_unit=${unitName}`,
    `tube_rollups=${rollup.length}`,
    `stock_snap_tol=${STOCK_SNAP_TOL_IN}`,
    gate.allowed ? "dimension_gate=allowed" : `dimension_gate=${gate.reason ?? "blocked"}`,
    "staged_factory_review_only",
  ];
  if (gate.widthDepthSwap) flags.push("width_depth_swap");
  if (gate.mirrored) flags.push("mirrored_transform");
  if (gate.nonUniformScale) flags.push("non_uniform_scale");

  return {
    sourceFile: sourceLabel,
    exportedAt: new Date().toISOString(),
    productHint: path.basename(sourceLabel, path.extname(sourceLabel)),
    overall: {
      lengthIn: overall.lengthIn != null ? round2(overall.lengthIn) : null,
      depthIn: overall.depthIn != null ? round2(overall.depthIn) : null,
      heightIn: overall.heightIn != null ? round2(overall.heightIn) : null,
    },
    assemblies: [],
    sticks: [...byDef.values()],
    flags,
    auditBucket: "nested_groups",
  };
}

function walkScene(
  $: cheerio.CheerioAPI,
  geometries: Map<string, MeshGeom>,
  inchesPerUnit: number,
): { hits: InstanceHit[]; globalAabb: Vec3 | null } {
  const hits: InstanceHit[] = [];
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;

  const libraryNodes = new Map<string, unknown>();
  $("library_nodes node").each((_, el) => {
    const id = $(el).attr("id");
    if (id) libraryNodes.set(id, el);
  });

  function walk(node: unknown, parentMat: Mat4, pathParts: string[], depth: number): void {
    if (depth > 64) return;
    const $node = $(node as never);
    const name = $node.attr("name") || $node.attr("id") || "node";
    if (/^skp_camera/i.test(name)) return;

    let mat = parentMat;
    const matrixText = $node.children("matrix").first().text();
    if (matrixText.trim()) {
      mat = mulMat(parentMat, parseMatrix(matrixText));
    }

    // translate / rotate / scale elements (rare in SketchUp exports)
    $node.children("translate").each((_, tEl) => {
      const nums = parseFloatList($(tEl).text());
      if (nums.length >= 3) {
        const t: Mat4 = [1, 0, 0, nums[0]!, 0, 1, 0, nums[1]!, 0, 0, 1, nums[2]!, 0, 0, 0, 1];
        mat = mulMat(mat, t);
      }
    });

    const nextPath = [...pathParts, name];
    const flags = transformFlags(mat);

    $node.children("instance_geometry").each((_, ig) => {
      const url = ($(ig).attr("url") || "").replace(/^#/, "");
      const geo = geometries.get(url);
      if (!geo) return;

      const world: Vec3[] = [];
      for (let i = 0; i < geo.positions.length; i += 3) {
        const local: Vec3 = [geo.positions[i]!, geo.positions[i + 1]!, geo.positions[i + 2]!];
        const g = transformPointRowMajor(mat, local);
        const p: Vec3 = [
          g[0]! * inchesPerUnit,
          g[1]! * inchesPerUnit,
          g[2]! * inchesPerUnit,
        ];
        world.push(p);
        minX = Math.min(minX, p[0]!);
        minY = Math.min(minY, p[1]!);
        minZ = Math.min(minZ, p[2]!);
        maxX = Math.max(maxX, p[0]!);
        maxY = Math.max(maxY, p[1]!);
        maxZ = Math.max(maxZ, p[2]!);
      }

      const tris: Array<[number, number, number]> = [];
      for (let i = 0; i + 2 < geo.triangles.length; i += 3) {
        tris.push([geo.triangles[i]!, geo.triangles[i + 1]!, geo.triangles[i + 2]!]);
      }

      const measured = measureByFaceNormals(world, tris, flags.mirrored);
      const localSize: Vec3 = [
        geo.size[0]! * inchesPerUnit,
        geo.size[1]! * inchesPerUnit,
        geo.size[2]! * inchesPerUnit,
      ];
      const scaledSize: Vec3 = measured
        ? [measured.longPointIn, measured.sectionMajorIn, measured.sectionMinorIn]
        : [
            localSize[0]! * flags.scale[0]!,
            localSize[1]! * flags.scale[1]!,
            localSize[2]! * flags.scale[2]!,
          ];

      const { partClass, reason } = classifyPart({
        nodeName: name,
        measured,
        localSize: scaledSize,
      });

      const stock =
        measured && isCutStickClass(partClass, reason)
          ? snapSection(measured.sectionMajorIn, measured.sectionMinorIn, STOCK_SNAP_TOL_IN)
          : null;

      let provenance: MeasurementProvenance = "exact_cad";
      if (flags.mirrored || flags.nonUniformScale) provenance = "needs_review";
      else if (!measured || tris.length === 0) provenance = "inferred";
      else if (partClass === "unknown_review") provenance = "needs_review";
      else if (partClass === "plate" || partClass === "hardware" || partClass === "organic_cushion") {
        provenance = "inferred";
      } else if (stock?.flag) {
        provenance = "inferred";
      }

      hits.push({
        nodeName: name,
        nodeId: $node.attr("id") || name,
        geometryId: url,
        localSize,
        scaledSize,
        scale: flags.scale,
        path: nextPath,
        mirrored: flags.mirrored,
        nonUniformScale: flags.nonUniformScale,
        partClass,
        classReason: reason,
        longPointIn: measured ? round2(measured.longPointIn) : null,
        shortPointIn: measured ? round2(measured.shortPointIn) : null,
        miterDegA: measured?.miterDegA ?? null,
        miterDegB: measured?.miterDegB ?? null,
        sectionMajorIn: measured ? round2(measured.sectionMajorIn) : null,
        sectionMinorIn: measured ? round2(measured.sectionMinorIn) : null,
        stockSnap: stock,
        provenance,
        faceCount: measured?.faceCount ?? 0,
      });
    });

    $node.children("instance_node").each((_, inst) => {
      const url = ($(inst).attr("url") || "").replace(/^#/, "");
      const lib = libraryNodes.get(url);
      if (lib) walk(lib, mat, nextPath, depth + 1);
    });

    $node.children("node").each((_, child) => {
      walk(child, mat, nextPath, depth + 1);
    });
  }

  $("library_visual_scenes visual_scene > node").each((_, el) => {
    walk(el, IDENTITY, [], 0);
  });

  const globalAabb =
    minX === Infinity ? null : ([maxX - minX, maxY - minY, maxZ - minZ] as Vec3);
  return { hits, globalAabb };
}

function overallFromAabb(
  aabb: Vec3 | null,
  upAxis: string,
): { lengthIn: number | null; depthIn: number | null; heightIn: number | null } {
  if (!aabb) return { lengthIn: null, depthIn: null, heightIn: null };
  const axis = upAxis.toUpperCase();
  if (axis === "Y_UP") {
    return { lengthIn: aabb[0], depthIn: aabb[2], heightIn: aabb[1] };
  }
  // Z_UP default (SketchUp)
  return { lengthIn: aabb[0], depthIn: aabb[1], heightIn: aabb[2] };
}

export function parseDaeWeldmentFromXml(
  xmlInput: string | Buffer,
  sourceLabel: string,
): ParseDaeResult {
  const xml =
    typeof xmlInput === "string" ? xmlInput : xmlInput.toString("utf8");
  const $ = cheerio.load(xml, { xml: { xmlMode: true } });
  const unitNode = $("asset unit");
  const unitName = unitNode.attr("name") || "unknown";
  const meterVal = Number(unitNode.attr("meter")) || 0.0254;
  const inchesPerUnit = meterVal * 39.37007874015748;
  const upAxis = ($("asset up_axis").first().text() || "Z_UP").trim() || "Z_UP";

  const geometries = loadGeometries($);
  const { hits, globalAabb } = walkScene($, geometries, inchesPerUnit);
  const overall = overallFromAabb(globalAabb, upAxis);
  const dimensionGate = evaluateCadDimensionGate({
    overall,
    sourceLabel,
    hits,
  });

  const rollup = rollupTubes(hits);
  const cutList = extractDaeCutList(rollup);
  const buildPlan = extractDaeShopBuildPlan(rollup);
  const reviewQueue = hits
    .filter(
      (h) =>
        h.partClass === "unknown_review" ||
        h.provenance === "needs_review" ||
        h.partClass === "plate",
    )
    .map((h) => ({
      nodeName: h.nodeName,
      partClass: h.partClass,
      reason: h.classReason,
    }));

  return {
    unit: unitName,
    upAxis,
    geometries: geometries.size,
    instances: hits.length,
    hits,
    rollup,
    draft: rollup.map((r) => ({
      profile: r.profile,
      length: r.length,
      qty: r.qty,
      sourceAccuracy: r.sourceAccuracy,
    })),
    cutList,
    buildPlan,
    walker: toWalkerExport(sourceLabel, hits, rollup, unitName, overall, dimensionGate),
    dimensionGate,
    reviewQueue,
  };
}

export function parseDaeWeldment(daePath: string): ParseDaeResult {
  return parseDaeWeldmentFromXml(fs.readFileSync(daePath, "utf8"), daePath);
}

/** Test helper: build a minimal axis-aligned box mesh in inches. */
export function buildBoxTriangles(
  min: Vec3,
  max: Vec3,
): { positions: Vec3[]; triangles: Array<[number, number, number]> } {
  const [x0, y0, z0] = min;
  const [x1, y1, z1] = max;
  const positions: Vec3[] = [
    [x0, y0, z0],
    [x1, y0, z0],
    [x1, y1, z0],
    [x0, y1, z0],
    [x0, y0, z1],
    [x1, y0, z1],
    [x1, y1, z1],
    [x0, y1, z1],
  ];
  const triangles: Array<[number, number, number]> = [
    [0, 1, 2], [0, 2, 3],
    [4, 6, 5], [4, 7, 6],
    [0, 4, 5], [0, 5, 1],
    [1, 5, 6], [1, 6, 2],
    [2, 6, 7], [2, 7, 3],
    [3, 7, 4], [3, 4, 0],
  ];
  return { positions, triangles };
}

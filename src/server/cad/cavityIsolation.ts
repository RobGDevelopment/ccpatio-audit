/**
 * PR #47 — Azimuthal grab-handle pocket isolation (TypeScript mirror of
 * Finisher v2.1.1 `_detect_recessed_cavity_faces`). Used by Vitest to prove
 * 360° flute rings stay Body while localized recesses become Fixed_Accent_Dark.
 */
import { FINISHER_V21_CONTRACT } from "@/server/cad/v2CandidatePaths";

export type CavityFaceSample = {
  id: number;
  /** World X (horizontal). */
  x: number;
  /** World Y (vertical / up). */
  y: number;
  /** World Z (horizontal depth). */
  z: number;
  /** Unit normal. */
  nx: number;
  ny: number;
  nz: number;
  area: number;
  /** Optional adjacency list (face ids sharing an edge). */
  neighbors?: number[];
};

export type CavityIsolationResult = {
  acceptedFaceIds: number[];
  rejectedReasonByFaceId: Record<number, string>;
  clusters: Array<{
    faceIds: number[];
    deltaThetaDeg: number;
    areaPct: number;
    yCentroidFrac: number;
    accepted: boolean;
    reason?: string;
  }>;
  totalFixedAccentPct: number;
};

const CFG = FINISHER_V21_CONTRACT.cavityIsolation;
const HARD_MAX = FINISHER_V21_CONTRACT.gateA.fixedAccentDarkAreaHardMaxPct;

export function azimuthalSpanDeg(
  points: Array<{ x: number; z: number }>,
  cx: number,
  cz: number,
): number {
  if (points.length === 0) return 0;
  if (points.length === 1) return 0;
  const angles = points
    .map((p) => {
      const deg = (Math.atan2(p.z - cz, p.x - cx) * 180) / Math.PI;
      return ((deg % 360) + 360) % 360;
    })
    .sort((a, b) => a - b);
  let maxGap = 0;
  for (let i = 0; i < angles.length - 1; i++) {
    maxGap = Math.max(maxGap, angles[i + 1]! - angles[i]!);
  }
  maxGap = Math.max(maxGap, angles[0]! + 360 - angles[angles.length - 1]!);
  return Math.max(0, Math.min(360, 360 - maxGap));
}

function connectedComponents(
  faceIds: number[],
  adj: Map<number, number[]>,
): number[][] {
  const wanted = new Set(faceIds);
  const seen = new Set<number>();
  const comps: number[][] = [];
  for (const start of faceIds) {
    if (seen.has(start)) continue;
    const stack = [start];
    const comp: number[] = [];
    seen.add(start);
    while (stack.length) {
      const cur = stack.pop()!;
      comp.push(cur);
      for (const nb of adj.get(cur) ?? []) {
        if (wanted.has(nb) && !seen.has(nb)) {
          seen.add(nb);
          stack.push(nb);
        }
      }
    }
    comps.push(comp);
  }
  return comps;
}

/**
 * Pure geometric filter: keep only azimuthally localized recessed pockets.
 * 360° flute rings (Δθ ≥ 75°) and underside faces are rejected → stay Body.
 */
export function isolateRecessedHandlePockets(
  faces: CavityFaceSample[],
): CavityIsolationResult {
  const rejectedReasonByFaceId: Record<number, string> = {};
  if (faces.length === 0) {
    return {
      acceptedFaceIds: [],
      rejectedReasonByFaceId,
      clusters: [],
      totalFixedAccentPct: 0,
    };
  }

  const totalArea = faces.reduce((s, f) => s + Math.max(f.area, 0), 0) || 1;
  const ys = faces.map((f) => f.y);
  const yMin = Math.min(...ys);
  const yMax = Math.max(...ys);
  const H = Math.max(yMax - yMin, 1e-6);
  const cx = faces.reduce((s, f) => s + f.x, 0) / faces.length;
  const cz = faces.reduce((s, f) => s + f.z, 0) / faces.length;
  const rHull =
    Math.max(...faces.map((f) => Math.hypot(f.x - cx, f.z - cz))) || 1;

  const candidates: number[] = [];
  const byId = new Map(faces.map((f) => [f.id, f]));

  for (const f of faces) {
    const yRel = (f.y - yMin) / H;
    if (f.ny < CFG.undersideNyMax || yRel < CFG.baseYFracMax) {
      rejectedReasonByFaceId[f.id] = "underside_or_base";
      continue;
    }
    const r = Math.hypot(f.x - cx, f.z - cz);
    if (r / rHull >= 0.9) {
      rejectedReasonByFaceId[f.id] = "outer_hull";
      continue;
    }
    const outLen = Math.hypot(f.x - cx, f.z - cz);
    if (outLen < 1e-6) {
      candidates.push(f.id);
      continue;
    }
    const ox = (f.x - cx) / outLen;
    const oz = (f.z - cz) / outLen;
    const nLen = Math.hypot(f.nx, f.nz);
    if (nLen < 1e-6) {
      rejectedReasonByFaceId[f.id] = "no_horizontal_normal";
      continue;
    }
    const nhx = f.nx / nLen;
    const nhz = f.nz / nLen;
    if (nhx * ox + nhz * oz < -0.15) {
      candidates.push(f.id);
    } else {
      rejectedReasonByFaceId[f.id] = "not_inward";
    }
  }

  const adj = new Map<number, number[]>();
  for (const f of faces) {
    adj.set(f.id, f.neighbors ?? []);
  }
  // If no explicit neighbors, treat each face as its own component
  const comps = connectedComponents(candidates, adj);
  const clusters: CavityIsolationResult["clusters"] = [];
  const accepted: number[] = [];
  let acceptedArea = 0;

  for (const comp of comps) {
    const pts = comp.map((id) => {
      const f = byId.get(id)!;
      return { x: f.x, z: f.z, y: f.y, area: f.area };
    });
    const area = pts.reduce((s, p) => s + p.area, 0);
    const areaPct = (100 * area) / totalArea;
    const yCent = pts.reduce((s, p) => s + p.y, 0) / pts.length;
    const yCentroidFrac = (yCent - yMin) / H;
    const deltaThetaDeg = azimuthalSpanDeg(pts, cx, cz);

    let acceptedCluster = true;
    let reason: string | undefined;
    if (areaPct < CFG.minClusterAreaPct || areaPct > CFG.maxClusterAreaPct) {
      acceptedCluster = false;
      reason = `area_pct=${areaPct.toFixed(2)}`;
    } else if (
      yCentroidFrac < CFG.minElevationFrac ||
      yCentroidFrac > CFG.maxElevationFrac
    ) {
      acceptedCluster = false;
      reason = `elevation=${yCentroidFrac.toFixed(2)}`;
    } else if (deltaThetaDeg >= CFG.maxAzimuthalSpanDeg) {
      acceptedCluster = false;
      reason = `broad_or_flute_delta_theta=${deltaThetaDeg.toFixed(1)}`;
    } else if (
      ((acceptedArea + area) / totalArea) * 100 >
      HARD_MAX
    ) {
      acceptedCluster = false;
      reason = "total_fixed_accent_cap";
    }

    clusters.push({
      faceIds: comp,
      deltaThetaDeg,
      areaPct,
      yCentroidFrac,
      accepted: acceptedCluster,
      reason,
    });

    if (acceptedCluster) {
      accepted.push(...comp);
      acceptedArea += area;
    } else {
      for (const id of comp) {
        rejectedReasonByFaceId[id] = reason ?? "rejected";
      }
    }
  }

  return {
    acceptedFaceIds: accepted,
    rejectedReasonByFaceId,
    clusters,
    totalFixedAccentPct: (100 * acceptedArea) / totalArea,
  };
}

/** Synthetic 360° flute ring (should yield 0% Fixed_Accent_Dark). */
export function makeFluteRingFixture(count = 24): CavityFaceSample[] {
  const faces: CavityFaceSample[] = [];
  const R = 8;
  for (let i = 0; i < count; i++) {
    const theta = (i / count) * Math.PI * 2;
    const x = Math.cos(theta) * R * 0.82;
    const z = Math.sin(theta) * R * 0.82;
    // Inward normals (toward axis) — classic flute valley false-positive
    const nx = -Math.cos(theta);
    const nz = -Math.sin(theta);
    faces.push({
      id: i,
      x,
      y: 6, // mid-height
      z,
      nx,
      ny: 0,
      nz,
      area: 2.5,
      neighbors: [(i - 1 + count) % count, (i + 1) % count],
    });
  }
  return faces;
}

/** Synthetic localized grab-handle pocket (~40° span, ~2% area). */
export function makeHandlePocketFixture(): CavityFaceSample[] {
  const faces: CavityFaceSample[] = [];
  // Hull fillers (not candidates — outward or far). Span height 0→16.
  for (let i = 0; i < 20; i++) {
    const theta = (i / 20) * Math.PI * 2;
    faces.push({
      id: 1000 + i,
      x: Math.cos(theta) * 9,
      y: i % 2 === 0 ? 2 : 14,
      z: Math.sin(theta) * 9,
      nx: Math.cos(theta),
      ny: 0,
      nz: Math.sin(theta),
      area: 4,
      neighbors: [],
    });
  }
  // Localized inward pocket around +X at mid elevation (~0.5 H)
  for (let i = 0; i < 5; i++) {
    const theta = -0.3 + (i / 4) * 0.6; // ~34° span
    const x = Math.cos(theta) * 6.5;
    const z = Math.sin(theta) * 6.5;
    faces.push({
      id: i,
      x,
      y: 8,
      z,
      nx: -Math.cos(theta),
      ny: 0.05,
      nz: -Math.sin(theta),
      area: 0.8,
      neighbors: i > 0 ? [i - 1, i + 1 < 5 ? i + 1 : i] : [1],
    });
  }
  return faces;
}

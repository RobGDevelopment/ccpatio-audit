/**
 * PR #45 — Gate A dimension / topology contract (TypeScript mirror of qa-assert-glb.py).
 * Fail-closed: any violation returns ok=false (never soft-passes Stand-Ins).
 */
import { FINISHER_V21_CONTRACT } from "@/server/cad/v2CandidatePaths";

export type GateADims = {
  /** Catalog L (longest horizontal), W (depth), H (height) in inches. */
  targetLwh: [number, number, number];
  /** Measured mesh L,W,H in inches (same convention). */
  measuredLwh: [number, number, number];
  minY: number;
};

export type GateAUvReport = {
  hasTexcoord0: boolean;
  hasTexcoord1: boolean;
};

export type GateAMaterialReport = {
  names: string[];
  fixedAccentDarkAreaPct?: number | null;
  requireFixedAccentDark?: boolean;
  /**
   * Live swatch / WAPF configurable slots that MUST exist on the compiled GLB.
   * Gate A fails closed if any are missing (e.g. Frame+Cushion seating).
   */
  requiredSlots?: string[] | null;
};

export type GateADihedralReport = {
  /** Edges with dihedral > 38° should have sharp split (dot < 0.85). */
  sharpFluteEdgeCount?: number;
  sharpFlutePass?: boolean | null;
  /** Edges with dihedral < 12° should be smooth (dot > 0.98). */
  smoothWallEdgeCount?: number;
  smoothWallPass?: boolean | null;
};

export type GateAHeroPosterReport = {
  bytes?: number | null;
  path?: string | null;
  /** True when luminance variance is near-zero (blank/clipped). */
  uniformLuminance?: boolean | null;
};

export type GateAInput = GateADims & {
  uv?: GateAUvReport;
  materials?: GateAMaterialReport;
  dihedral?: GateADihedralReport;
  heroPoster?: GateAHeroPosterReport;
  sku?: string;
  sourceLabel?: string;
};

export type GateAReport = {
  ok: boolean;
  sku?: string;
  sourceLabel?: string;
  errors: string[];
  checks: Record<string, unknown>;
  contractVersion: string;
};

const TOL = FINISHER_V21_CONTRACT.gateA.dimToleranceIn;
const FLOOR = FINISHER_V21_CONTRACT.gateA.floorMinYIn;

export function assertGateADimensions(input: GateADims): string[] {
  const errors: string[] = [];
  const labels = ["L", "W", "H"] as const;
  for (let i = 0; i < 3; i++) {
    const got = input.measuredLwh[i];
    const want = input.targetLwh[i];
    const delta = Math.abs(got - want);
    if (delta > TOL) {
      errors.push(
        `bbox_${labels[i]}: got ${got.toFixed(3)} want ${want.toFixed(3)} (±${TOL}) delta=${delta.toFixed(3)}`,
      );
    }
  }
  if (input.minY < FLOOR[0] || input.minY > FLOOR[1]) {
    errors.push(
      `floor_origin_y: minY=${input.minY.toFixed(4)} want ∈ [${FLOOR[0]}, ${FLOOR[1]}]`,
    );
  }
  return errors;
}

export function evaluateGateA(input: GateAInput): GateAReport {
  const errors: string[] = [];
  errors.push(...assertGateADimensions(input));

  const checks: Record<string, unknown> = {
    targetLwh: input.targetLwh,
    measuredLwh: input.measuredLwh,
    minY: input.minY,
    dimToleranceIn: TOL,
  };

  if (input.uv) {
    checks.uv = input.uv;
    if (!input.uv.hasTexcoord0) errors.push("missing_TEXCOORD_0");
    if (!input.uv.hasTexcoord1) errors.push("missing_TEXCOORD_1");
  }

  if (input.materials) {
    checks.materials = input.materials;
    const names = new Set(input.materials.names);
    if (
      input.materials.requireFixedAccentDark &&
      !names.has("Fixed_Accent_Dark")
    ) {
      errors.push("missing_usemtl:Fixed_Accent_Dark");
    }
    const required = (input.materials.requiredSlots ?? []).filter(Boolean);
    checks.requiredSlots = required;
    for (const slot of required) {
      if (!names.has(slot)) {
        errors.push(
          `missing_required_slot:${slot} have=${[...names].sort().join(",")} (live swatch target coverage fail-closed)`,
        );
      }
    }
    const areaPct = input.materials.fixedAccentDarkAreaPct;
    const maxPct =
      FINISHER_V21_CONTRACT.gateA.fixedAccentDarkAreaMaxPct ?? 12.0;
    if (typeof areaPct === "number" && areaPct > maxPct) {
      errors.push(
        `fixed_accent_dark_area: ${areaPct.toFixed(2)}% > ${maxPct}% (flute over-classification)`,
      );
    }
  }

  if (input.heroPoster) {
    checks.heroPoster = input.heroPoster;
    const minBytes =
      FINISHER_V21_CONTRACT.gateA.heroPosterMinBytes ?? 15_000;
    const maxBytes =
      FINISHER_V21_CONTRACT.gateA.heroPosterMaxBytes ?? 120_000;
    if (
      typeof input.heroPoster.bytes === "number" &&
      input.heroPoster.bytes < minBytes
    ) {
      errors.push(
        `hero_poster_too_small: ${input.heroPoster.bytes} B < ${minBytes} B`,
      );
    }
    if (
      typeof input.heroPoster.bytes === "number" &&
      input.heroPoster.bytes > maxBytes
    ) {
      errors.push(
        `hero_poster_too_large: ${input.heroPoster.bytes} B > ${maxBytes} B ` +
          "(lossy WebP quality=80 required; lossless/RGBA bombs fail Gate A)",
      );
    }
    if (input.heroPoster.uniformLuminance === true) {
      errors.push("hero_poster_uniform: blank / flat clip");
    }
  }

  if (input.dihedral) {
    checks.dihedral = input.dihedral;
    if (input.dihedral.sharpFlutePass === false) {
      errors.push("flute_sharp_split_failed");
    }
    if (input.dihedral.smoothWallPass === false) {
      errors.push("curved_wall_smooth_failed");
    }
  }

  return {
    ok: errors.length === 0,
    sku: input.sku,
    sourceLabel: input.sourceLabel,
    errors,
    checks,
    contractVersion: FINISHER_V21_CONTRACT.version,
  };
}

/**
 * Deterministic Stand-In block: known ~28" length mismatch must fail closed.
 * Bravada Double Chaise catalog 58×79×14 with a mesh measuring ~86" L.
 */
export function standInGateAFixture(): GateAInput {
  return {
    sku: "FIN-BRV-DOU-CHS-58X79",
    sourceLabel: "stand_in_bravada_double_chaise",
    targetLwh: [79, 58, 14],
    // Known pathology: stand-in mesh is ~+28" on the long axis.
    measuredLwh: [107, 58, 14],
    minY: 0.0,
    uv: { hasTexcoord0: true, hasTexcoord1: false },
    materials: { names: ["Frame", "Cushion"], requireFixedAccentDark: false },
  };
}

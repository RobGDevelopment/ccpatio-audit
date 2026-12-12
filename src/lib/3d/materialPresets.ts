/**
 * PR #44 — NeutralToneMapping-calibrated MeshPhysicalMaterial presets.
 * sheenColor = lerp(avgAlbedoLinear, 1.0, 0.35) for Sunbrella.
 */

import type { MaterialFamily } from "@/server/ecommerce/finish-material-registry";
import { ALBEDO_LINEAR_WHITE_CEILING } from "@/server/ecommerce/finish-material-registry";

export { ALBEDO_LINEAR_WHITE_CEILING };

export const NEUTRAL_TONE_MAPPING_EXPOSURE = 1.06;

export type MeshPhysicalPreset = {
  roughness: number;
  metalness: number;
  normalScale: [number, number];
  ior: number;
  specularIntensity: number;
  sheen: number;
  sheenRoughness: number;
  /** Fraction toward white for sheenColor lerp (0 = albedo only). */
  sheenColorLerp: number;
  clearcoat: number;
  clearcoatRoughness: number;
  envMapIntensity: number;
  aoMapIntensity: number;
};

export const MATERIAL_PRESETS: Record<MaterialFamily, MeshPhysicalPreset> = {
  sunbrella_cloth: {
    roughness: 0.86,
    metalness: 0.0,
    normalScale: [0.55, 0.55],
    ior: 1.49,
    specularIntensity: 0.35,
    sheen: 0.78,
    sheenRoughness: 0.62,
    sheenColorLerp: 0.35,
    clearcoat: 0.0,
    clearcoatRoughness: 1.0,
    envMapIntensity: 0.72,
    aoMapIntensity: 0.88,
  },
  ultraleather: {
    roughness: 0.52,
    metalness: 0.0,
    normalScale: [0.42, 0.42],
    ior: 1.48,
    specularIntensity: 0.75,
    sheen: 0.08,
    sheenRoughness: 0.8,
    sheenColorLerp: 0.2,
    clearcoat: 0.06,
    clearcoatRoughness: 0.55,
    envMapIntensity: 0.95,
    aoMapIntensity: 0.85,
  },
  powdercoat_matte: {
    roughness: 0.46,
    metalness: 0.08,
    normalScale: [0.1, 0.1],
    ior: 1.52,
    specularIntensity: 0.85,
    sheen: 0.0,
    sheenRoughness: 1.0,
    sheenColorLerp: 0,
    clearcoat: 0.04,
    clearcoatRoughness: 0.5,
    envMapIntensity: 1.08,
    aoMapIntensity: 0.82,
  },
  powdercoat_metallic: {
    roughness: 0.38,
    metalness: 0.38,
    normalScale: [0.12, 0.12],
    ior: 1.55,
    specularIntensity: 0.95,
    sheen: 0.0,
    sheenRoughness: 1.0,
    sheenColorLerp: 0,
    clearcoat: 0.12,
    clearcoatRoughness: 0.42,
    envMapIntensity: 1.22,
    aoMapIntensity: 0.82,
  },
  dekton_stone: {
    roughness: 0.34,
    metalness: 0.0,
    normalScale: [0.06, 0.06],
    ior: 1.54,
    specularIntensity: 0.9,
    sheen: 0.0,
    sheenRoughness: 1.0,
    sheenColorLerp: 0,
    clearcoat: 0.14,
    clearcoatRoughness: 0.32,
    envMapIntensity: 1.12,
    aoMapIntensity: 0.75,
  },
  tenjam_rotomold_pe: {
    roughness: 0.36,
    metalness: 0.0,
    normalScale: [0.14, 0.14],
    ior: 1.51,
    specularIntensity: 0.85,
    sheen: 0.0,
    sheenRoughness: 1.0,
    sheenColorLerp: 0,
    clearcoat: 0.18,
    clearcoatRoughness: 0.4,
    envMapIntensity: 1.05,
    aoMapIntensity: 0.82,
  },
  ironwood_hardwood: {
    roughness: 0.44,
    metalness: 0.0,
    normalScale: [0.28, 0.28],
    ior: 1.53,
    specularIntensity: 0.8,
    sheen: 0.06,
    sheenRoughness: 0.75,
    sheenColorLerp: 0.15,
    clearcoat: 0.16,
    clearcoatRoughness: 0.45,
    envMapIntensity: 1.0,
    aoMapIntensity: 0.82,
  },
};

export const FIXED_ACCENT_DARK_PRESET: MeshPhysicalPreset = {
  roughness: 0.58,
  metalness: 0.05,
  normalScale: [0.08, 0.08],
  ior: 1.5,
  specularIntensity: 0.6,
  sheen: 0.0,
  sheenRoughness: 1.0,
  sheenColorLerp: 0,
  clearcoat: 0.0,
  clearcoatRoughness: 1.0,
  envMapIntensity: 0.75,
  aoMapIntensity: 0.95,
};

export function srgbHexToLinearRgb(hex: string): [number, number, number] {
  const h = hex.replace("#", "").trim();
  const n = parseInt(h.length === 3 ? h.split("").map((c) => c + c).join("") : h, 16);
  const srgb = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((c) => c / 255);
  return srgb.map((c) =>
    c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4),
  ) as [number, number, number];
}

export function clampAlbedoLinear(
  rgb: [number, number, number],
  ceiling = ALBEDO_LINEAR_WHITE_CEILING,
): [number, number, number] {
  const max = Math.max(...rgb);
  if (max <= ceiling) return rgb;
  const scale = ceiling / max;
  return [rgb[0] * scale, rgb[1] * scale, rgb[2] * scale];
}

export function sheenColorFromAlbedo(
  albedoLinear: [number, number, number],
  lerpTowardWhite: number,
): [number, number, number] {
  const t = Math.max(0, Math.min(1, lerpTowardWhite));
  return [
    albedoLinear[0] + (1 - albedoLinear[0]) * t,
    albedoLinear[1] + (1 - albedoLinear[1]) * t,
    albedoLinear[2] + (1 - albedoLinear[2]) * t,
  ];
}

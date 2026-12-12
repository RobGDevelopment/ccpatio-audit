/**
 * PR #44 — Unified finish → PBR material / substrate registry.
 * Covers the exact 32 e-com finishes + live Tenjam Splash (Freelo/Ripple WAPF) + Ironwood.
 */

import { ECOMMERCE_32_FINISHES } from "@/server/ecommerce/ecommerce-32-finish-roster";

export const SUBSTRATE_IDS = [
  "sub_sunbrella_boucle",
  "sub_sunbrella_jacquard",
  "sub_ultraleather_pebble",
  "sub_powdercoat_matte",
  "sub_powdercoat_metallic",
  "sub_dekton_honed",
  "sub_rotomold_pe",
  "sub_ironwood_grain",
] as const;

export type SubstrateId = (typeof SUBSTRATE_IDS)[number];

export type MaterialFamily =
  | "sunbrella_cloth"
  | "ultraleather"
  | "powdercoat_matte"
  | "powdercoat_metallic"
  | "dekton_stone"
  | "tenjam_rotomold_pe"
  | "ironwood_hardwood";

export type RenderMode = "textured_ktx2" | "solid_calibrated" | "speckled_pe_ktx2";

export type FinishMaterialBinding = {
  sku: string;
  displayName: string;
  finishCategory: "fabric" | "powder" | "dekton" | "tenjam" | "ironwood" | "accent";
  materialFamily: MaterialFamily;
  substrateId: SubstrateId;
  targetSlots: string[];
  renderMode: RenderMode;
  baseColorSrgbHex: string;
  repeatInchesX: number;
  repeatInchesY: number;
};

/** Live WAPF Splash colors from Freelo #28325 + Ripple #28335 (identical 16). */
export const TENJAM_SPLASH_FINISHES: readonly FinishMaterialBinding[] = [
  { sku: "TJM-ANTHR", displayName: "Anthracite Gray", finishCategory: "tenjam", materialFamily: "tenjam_rotomold_pe", substrateId: "sub_rotomold_pe", targetSlots: ["Body"], renderMode: "solid_calibrated", baseColorSrgbHex: "#4A4A4C", repeatInchesX: 0.5, repeatInchesY: 0.5 },
  { sku: "TJM-DKBLU", displayName: "Dark Blue", finishCategory: "tenjam", materialFamily: "tenjam_rotomold_pe", substrateId: "sub_rotomold_pe", targetSlots: ["Body"], renderMode: "solid_calibrated", baseColorSrgbHex: "#1E3A5F", repeatInchesX: 0.5, repeatInchesY: 0.5 },
  { sku: "TJM-DSSND", displayName: "Desert Sandstone", finishCategory: "tenjam", materialFamily: "tenjam_rotomold_pe", substrateId: "sub_rotomold_pe", targetSlots: ["Body"], renderMode: "speckled_pe_ktx2", baseColorSrgbHex: "#C4B49A", repeatInchesX: 4, repeatInchesY: 4 },
  { sku: "TJM-GRYGR", displayName: "Gray Granite", finishCategory: "tenjam", materialFamily: "tenjam_rotomold_pe", substrateId: "sub_rotomold_pe", targetSlots: ["Body"], renderMode: "speckled_pe_ktx2", baseColorSrgbHex: "#8A8A8A", repeatInchesX: 4, repeatInchesY: 4 },
  { sku: "TJM-LTBLU", displayName: "Light Blue", finishCategory: "tenjam", materialFamily: "tenjam_rotomold_pe", substrateId: "sub_rotomold_pe", targetSlots: ["Body"], renderMode: "solid_calibrated", baseColorSrgbHex: "#7BA7C9", repeatInchesX: 0.5, repeatInchesY: 0.5 },
  { sku: "TJM-LIMEG", displayName: "Lime Green", finishCategory: "tenjam", materialFamily: "tenjam_rotomold_pe", substrateId: "sub_rotomold_pe", targetSlots: ["Body"], renderMode: "solid_calibrated", baseColorSrgbHex: "#A8C94A", repeatInchesX: 0.5, repeatInchesY: 0.5 },
  { sku: "TJM-MDBLU", displayName: "Medium Blue", finishCategory: "tenjam", materialFamily: "tenjam_rotomold_pe", substrateId: "sub_rotomold_pe", targetSlots: ["Body"], renderMode: "solid_calibrated", baseColorSrgbHex: "#3B6EA5", repeatInchesX: 0.5, repeatInchesY: 0.5 },
  { sku: "TJM-MDGRY", displayName: "Medium Gray", finishCategory: "tenjam", materialFamily: "tenjam_rotomold_pe", substrateId: "sub_rotomold_pe", targetSlots: ["Body"], renderMode: "solid_calibrated", baseColorSrgbHex: "#7C7F82", repeatInchesX: 0.5, repeatInchesY: 0.5 },
  { sku: "TJM-ORANG", displayName: "Orange", finishCategory: "tenjam", materialFamily: "tenjam_rotomold_pe", substrateId: "sub_rotomold_pe", targetSlots: ["Body"], renderMode: "solid_calibrated", baseColorSrgbHex: "#E67A2E", repeatInchesX: 0.5, repeatInchesY: 0.5 },
  { sku: "TJM-RED01", displayName: "Red", finishCategory: "tenjam", materialFamily: "tenjam_rotomold_pe", substrateId: "sub_rotomold_pe", targetSlots: ["Body"], renderMode: "solid_calibrated", baseColorSrgbHex: "#C0392B", repeatInchesX: 0.5, repeatInchesY: 0.5 },
  { sku: "TJM-RIVER", displayName: "River Rock", finishCategory: "tenjam", materialFamily: "tenjam_rotomold_pe", substrateId: "sub_rotomold_pe", targetSlots: ["Body"], renderMode: "speckled_pe_ktx2", baseColorSrgbHex: "#9A958C", repeatInchesX: 4, repeatInchesY: 4 },
  { sku: "TJM-SURF1", displayName: "Surf Blue", finishCategory: "tenjam", materialFamily: "tenjam_rotomold_pe", substrateId: "sub_rotomold_pe", targetSlots: ["Body"], renderMode: "solid_calibrated", baseColorSrgbHex: "#4FA3C7", repeatInchesX: 0.5, repeatInchesY: 0.5 },
  { sku: "TJM-VIOLE", displayName: "Violet", finishCategory: "tenjam", materialFamily: "tenjam_rotomold_pe", substrateId: "sub_rotomold_pe", targetSlots: ["Body"], renderMode: "solid_calibrated", baseColorSrgbHex: "#6B4C9A", repeatInchesX: 0.5, repeatInchesY: 0.5 },
  { sku: "TJM-WGRAN", displayName: "White Granite", finishCategory: "tenjam", materialFamily: "tenjam_rotomold_pe", substrateId: "sub_rotomold_pe", targetSlots: ["Body"], renderMode: "speckled_pe_ktx2", baseColorSrgbHex: "#E8E6E1", repeatInchesX: 4, repeatInchesY: 4 },
  { sku: "TJM-WHITE", displayName: "White", finishCategory: "tenjam", materialFamily: "tenjam_rotomold_pe", substrateId: "sub_rotomold_pe", targetSlots: ["Body"], renderMode: "solid_calibrated", baseColorSrgbHex: "#F4F3EF", repeatInchesX: 0.5, repeatInchesY: 0.5 },
  { sku: "TJM-YELLO", displayName: "Yellow", finishCategory: "tenjam", materialFamily: "tenjam_rotomold_pe", substrateId: "sub_rotomold_pe", targetSlots: ["Body"], renderMode: "solid_calibrated", baseColorSrgbHex: "#E8C84A", repeatInchesX: 0.5, repeatInchesY: 0.5 },
] as const;

export const IRONWOOD_FINISH: FinishMaterialBinding = {
  sku: "ACC-IRONWOOD-NAT",
  displayName: "Ironwood Natural",
  finishCategory: "ironwood",
  materialFamily: "ironwood_hardwood",
  substrateId: "sub_ironwood_grain",
  targetSlots: ["Ironwood"],
  renderMode: "textured_ktx2",
  baseColorSrgbHex: "#5C4033",
  repeatInchesX: 24,
  repeatInchesY: 6,
};

const JACQUARD_OR_STRIPE = new Set([
  "FAB-RIT-NEC",
  "FAB-RIT-ROS",
  "FAB-CAB-CLA",
  "FAB-PRE-FAW",
  "FAB-KIN-SIL",
]);

/** Physical inch repeats for patterned fabrics (master plan). */
const REPEAT_OVERRIDES: Record<string, { x: number; y: number }> = {
  "FAB-RIT-NEC": { x: 27, y: 25.25 },
  "FAB-RIT-ROS": { x: 27, y: 25.25 },
  "FAB-CAB-CLA": { x: 7, y: 7 },
  "FAB-PRE-FAW": { x: 8, y: 8 },
  "FAB-KIN-SIL": { x: 8, y: 8 },
};

export function bindingForEcommerce32(sku: string): FinishMaterialBinding | null {
  const f = ECOMMERCE_32_FINISHES.find((x) => x.sku === sku);
  if (!f) return null;

  if (f.family === "ultraleather") {
    return {
      sku: f.sku,
      displayName: f.displayName,
      finishCategory: "fabric",
      materialFamily: "ultraleather",
      substrateId: "sub_ultraleather_pebble",
      targetSlots: ["Cushion", "Pillows"],
      renderMode: "textured_ktx2",
      baseColorSrgbHex: f.hex,
      repeatInchesX: 0.6,
      repeatInchesY: 0.6,
    };
  }
  if (f.family === "dekton") {
    return {
      sku: f.sku,
      displayName: f.displayName,
      finishCategory: "dekton",
      materialFamily: "dekton_stone",
      substrateId: "sub_dekton_honed",
      targetSlots: ["Top"],
      renderMode: "textured_ktx2",
      baseColorSrgbHex: f.hex,
      repeatInchesX: 4,
      repeatInchesY: 4,
    };
  }
  if (f.family === "powder") {
    const metallic = f.sku === "PWD-OIL-RUB-BRONZE";
    return {
      sku: f.sku,
      displayName: f.displayName,
      finishCategory: "powder",
      materialFamily: metallic ? "powdercoat_metallic" : "powdercoat_matte",
      substrateId: metallic ? "sub_powdercoat_metallic" : "sub_powdercoat_matte",
      targetSlots: ["Frame"],
      renderMode: "solid_calibrated",
      baseColorSrgbHex: f.hex,
      repeatInchesX: metallic ? 0.5 : 0.4,
      repeatInchesY: metallic ? 0.5 : 0.4,
    };
  }

  // Sunbrella
  const jacquard = JACQUARD_OR_STRIPE.has(f.sku);
  const rep = REPEAT_OVERRIDES[f.sku] ?? { x: 1, y: 1 };
  return {
    sku: f.sku,
    displayName: f.displayName,
    finishCategory: "fabric",
    materialFamily: "sunbrella_cloth",
    substrateId: jacquard ? "sub_sunbrella_jacquard" : "sub_sunbrella_boucle",
    targetSlots: ["Cushion", "Pillows"],
    renderMode: f.patternRepeatIn || jacquard ? "textured_ktx2" : "textured_ktx2",
    baseColorSrgbHex: f.hex,
    repeatInchesX: f.patternRepeatIn?.w ?? rep.x,
    repeatInchesY: f.patternRepeatIn?.h ?? rep.y,
  };
}

export const UNIFIED_FINISH_BINDINGS: readonly FinishMaterialBinding[] = [
  ...ECOMMERCE_32_FINISHES.map((f) => bindingForEcommerce32(f.sku)!),
  ...TENJAM_SPLASH_FINISHES,
  IRONWOOD_FINISH,
];

export const UNIFIED_FINISH_COUNT = UNIFIED_FINISH_BINDINGS.length; // 32 + 16 + 1 = 49

export function finishBindingBySku(sku: string): FinishMaterialBinding | null {
  const upper = sku.trim().toUpperCase();
  return UNIFIED_FINISH_BINDINGS.find((b) => b.sku === upper) ?? null;
}

/** Linear white albedo ceiling for NeutralToneMapping headroom. */
export const ALBEDO_LINEAR_WHITE_CEILING = 0.84;

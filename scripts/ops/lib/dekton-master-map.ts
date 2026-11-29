/**
 * Strike J — visually verified identity map for the 6 Dekton studio masters (+ the Bronze
 * powder chip). Each raw frame was opened full-size (8640x5760 landscape, or 5760x8640
 * portrait for Nilium) and matched to its true Cosentino stone by eye; the crop is a clean
 * 100% slab-interior square (no tape measure, no studio table, no slab edge).
 *
 * Pure data — shared by `remediate-dekton-swatches-and-family-grouping.ts` and the unit tests.
 */

export type RawFinishSpec = {
  sku: string;
  displayName: string;
  /** Path under `HighRezImages/`. */
  rawFile: string;
  /** Slab-interior square in post-EXIF-rotate raw coordinates. */
  crop: { left: number; top: number; width: number; height: number };
  /** What the full frame visibly shows. */
  identity: string;
  /** `STN-DKT-*` alias rows that must mirror the canonical URLs. */
  aliasSkus: string[];
  rawWidth: number;
  rawHeight: number;
  materialClass: "dekton" | "powder";
};

export const RAW_FINISH_SPECS: readonly RawFinishSpec[] = [
  {
    sku: "DKT-STRATO",
    displayName: "Strato",
    rawFile: "Dekton/PV204977.JPG",
    crop: { left: 1843, top: 576, width: 4608, height: 4608 },
    identity: "industrial grey cement with fine dark speckle",
    aliasSkus: ["STN-DKT-STRATO"],
    rawWidth: 8640,
    rawHeight: 5760,
    materialClass: "dekton",
  },
  {
    sku: "DKT-AURA",
    displayName: "Aura",
    rawFile: "Dekton/PV204981.JPG",
    crop: { left: 1584, top: 504, width: 4680, height: 4680 },
    identity: "crisp white Calacatta/Carrara marble with bold grey veining",
    aliasSkus: ["STN-DKT-AURA"],
    rawWidth: 8640,
    rawHeight: 5760,
    materialClass: "dekton",
  },
  {
    sku: "DKT-ALDEM",
    displayName: "Aldem",
    rawFile: "Dekton/PV204994.JPG",
    crop: { left: 1152, top: 432, width: 4896, height: 4896 },
    identity: "weathered Nordic grey-taupe wood-inspired linear surface",
    aliasSkus: ["STN-DKT-ALDEM"],
    rawWidth: 8640,
    rawHeight: 5760,
    materialClass: "dekton",
  },
  {
    sku: "DKT-LUMINA",
    displayName: "Lumina",
    rawFile: "Dekton/PV205002.JPG",
    crop: { left: 1584, top: 684, width: 4032, height: 4032 },
    identity: "smooth warm taupe / light-brown minimalist stone",
    aliasSkus: ["STN-DKT-LUMINA"],
    rawWidth: 8640,
    rawHeight: 5760,
    materialClass: "dekton",
  },
  {
    sku: "DKT-EDORA",
    displayName: "Entzo",
    rawFile: "Dekton/PV205008.JPG",
    crop: { left: 1584, top: 576, width: 4752, height: 4752 },
    identity: "white/ivory stone with warm golden-brown mottled veining",
    aliasSkus: ["STN-DKT-EDORA", "DKT-ENTZO"],
    rawWidth: 8640,
    rawHeight: 5760,
    materialClass: "dekton",
  },
  {
    sku: "DKT-NILIUM",
    displayName: "Nilium",
    rawFile: "Dekton/PV104825 copy.jpg",
    crop: { left: 972, top: 3348, width: 2538, height: 2538 },
    identity: "pale silver-cream textured industrial stone (portrait frame)",
    aliasSkus: ["STN-DKT-NILIUM"],
    rawWidth: 5760,
    rawHeight: 8640,
    materialClass: "dekton",
  },
  {
    sku: "PWD-OIL-RUB-BRONZE",
    displayName: "Bronze",
    rawFile: "PowderCoat/PV205104.JPG",
    crop: { left: 3060, top: 2250, width: 2340, height: 2340 },
    identity: "dark oil-rubbed bronze powder-coat chip",
    aliasSkus: [],
    rawWidth: 8640,
    rawHeight: 5760,
    materialClass: "powder",
  },
];

/** Finishes that have NO studio master — flagged placeholders get an honest flat swatch. */
export const NO_MASTER_PLACEHOLDER_SKUS: readonly string[] = [
  "FAB-BEA-ULT",
  "FAB-SNO-CAP",
  "FAB-BLA-MOO",
  "FAB-SAV-ULT",
  "PWD-FANUC-GRAY",
];

/** The synthetic dark diagonal sine-wave DKT-LUMINA used to serve. */
export const FORBIDDEN_LUMINA_SHA_PREFIXES: readonly string[] = ["db7cb"];

/**
 * Client-safe FIN-* mint helpers (no DB / Node builtins).
 */

import {
  buildAutoSku,
  type FacingMode,
} from "@/server/ecommerce/auto-sku-engine";
import type { ProductArchetype } from "@/server/ecommerce/build-dims";
import type { SurfaceProfile } from "@/server/ecommerce/portal-readiness";

export const STOREFRONT_COLLECTIONS = [
  { code: "BRV", label: "Bravada" },
  { code: "FLY", label: "Fly" },
  { code: "TRP", label: "Tropics" },
  { code: "KIN", label: "Kindle" },
] as const;

export const ARCHETYPE_TYPE_CODES: Record<
  ProductArchetype,
  { code: string; label: string }
> = {
  seating: { code: "SEAT", label: "Seating" },
  sectional: { code: "SEC", label: "Sectional" },
  daybed: { code: "DAY", label: "Daybed" },
  lounger: { code: "LNG", label: "Lounger" },
  table: { code: "TBL", label: "Table" },
  fire_table: { code: "FTB", label: "Fire Table" },
  pool: { code: "POL", label: "Pool" },
  heater_lamp: { code: "HTR", label: "Heater / Lamp" },
  umbrella: { code: "UMB", label: "Umbrella" },
  pillow_accessory: { code: "PIL", label: "Pillow / Accessory" },
};

export type MintVariationInput = {
  kind: "simple" | "size" | "handed";
  lengthIn?: number | null;
  depthIn?: number | null;
  heightIn?: number | null;
  diameterIn?: number | null;
  radiusIn?: number | null;
  netWeightLbs?: number | null;
  seatHeightIn?: number | null;
  backHeightIn?: number | null;
  armHeightIn?: number | null;
  tableHeightIn?: number | null;
  apronClearanceIn?: number | null;
  facing?: FacingMode;
  aluminumMsrp?: number | null;
  furnitureTypeCode?: string | null;
  furnitureTypeLabel?: string | null;
};

export type MintStorefrontProductInput = {
  collectionCode: string;
  collectionLabel: string;
  archetype: ProductArchetype;
  familyTitle: string;
  surfaceProfile: SurfaceProfile;
  description?: string | null;
  variations: MintVariationInput[];
  heroImageUrl?: string | null;
  galleryImageUrls?: string[];
  productVideoUrl?: string | null;
  model3dGlbUrl?: string | null;
  qaTestPrefix?: boolean;
  sheetOrderBase?: number;
};

/** Deterministic preview without DB — safe for client + unit tests. */
export function previewMintSkuPure(input: {
  collectionCode: string;
  furnitureTypeCode: string;
  lengthIn?: number | null;
  depthIn?: number | null;
  facing?: FacingMode;
  collectionLabel?: string;
  furnitureTypeLabel?: string;
}): string {
  return buildAutoSku({
    origin: "manufactured",
    collectionCode: input.collectionCode,
    furnitureTypeCode: input.furnitureTypeCode,
    lengthIn: input.lengthIn ?? null,
    depthIn: input.depthIn ?? null,
    facing: input.facing ?? "standard",
    collectionLabel: input.collectionLabel ?? input.collectionCode,
    furnitureTypeLabel: input.furnitureTypeLabel ?? input.furnitureTypeCode,
  }).sku;
}

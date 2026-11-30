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

/** Variation axis kinds shown in the New Storefront Product modal. */
export type MintVariationKind = "single" | "size" | "arm" | "handed";

/** Arm-style configuration for `kind: "arm"` rows. */
export type MintArmStyle = "armless" | "with_arms";

export type MintVariationInput = {
  /**
   * `single` = one standalone SKU (no size/config axis).
   * `size` = footprint variation.
   * `arm` = Armless / With Arms configuration.
   * `handed` = Left-Side (-LS) / Right-Side (-RS).
   * Legacy `"simple"` is accepted and normalized to `"single"`.
   */
  kind: MintVariationKind | "simple";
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
  armStyle?: MintArmStyle | null;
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

export type DraftVariation = MintVariationInput & { id: string };

export const VARIATION_KIND_LABELS: Record<MintVariationKind, string> = {
  single: "Single",
  size: "Size",
  arm: "Arm",
  handed: "Left / Right",
};

/** Normalize legacy `"simple"` → `"single"`. */
export function normalizeMintVariationKind(
  kind: MintVariationInput["kind"] | null | undefined,
): MintVariationKind {
  if (kind === "size" || kind === "arm" || kind === "handed" || kind === "single") {
    return kind;
  }
  return "single";
}

export function armStyleLabel(style: MintArmStyle | null | undefined): string | null {
  if (style === "armless") return "Armless";
  if (style === "with_arms") return "With Arms";
  return null;
}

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

function newDraftId(): string {
  return `v${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

export function createDraftVariation(
  kind: MintVariationKind,
  archetype: ProductArchetype,
  overrides: Partial<MintVariationInput> = {},
): DraftVariation {
  const typeDef = ARCHETYPE_TYPE_CODES[archetype];
  return {
    id: newDraftId(),
    lengthIn: kind === "single" ? 22 : 72,
    depthIn: kind === "single" ? 42 : 36,
    heightIn: kind === "single" ? 16 : 30,
    netWeightLbs: kind === "single" ? 35 : 80,
    aluminumMsrp: kind === "single" ? 1295 : 2495,
    facing: kind === "handed" ? "LS" : "standard",
    armStyle: kind === "arm" ? "armless" : null,
    furnitureTypeCode: typeDef.code,
    furnitureTypeLabel: typeDef.label,
    ...overrides,
    // kind always wins over overrides so callers cannot leave a mismatched axis.
    kind,
  };
}

/**
 * Single mode replaces the whole list with one non-axis row.
 * Prevents stale Size / Arm / Left-Right rows from polluting a simple mint.
 */
export function resetVariationsToSingle(
  archetype: ProductArchetype,
  seed?: Partial<MintVariationInput>,
): DraftVariation[] {
  return [createDraftVariation("single", archetype, seed)];
}

/** Append a Size / Arm / Left-Right row. Switching away from Sole Single keeps prior rows. */
export function appendVariation(
  prev: DraftVariation[],
  kind: Exclude<MintVariationKind, "single">,
  archetype: ProductArchetype,
): DraftVariation[] {
  return [...prev, createDraftVariation(kind, archetype)];
}

/**
 * Remove a draft row by id. Never leaves an empty list — falls back to one Single.
 * Clearing the last multi-axis row collapses to Single so main/sub state cannot go stale.
 */
export function removeVariation(
  prev: DraftVariation[],
  id: string,
  archetype: ProductArchetype,
): DraftVariation[] {
  const next = prev.filter((row) => row.id !== id);
  if (next.length === 0) return resetVariationsToSingle(archetype);
  // If only one row remains and it was a multi-axis kind, keep it (operator may still edit).
  return next;
}

/** True when the draft set is a lone Single (no size/config axes). */
export function isSingleOnlyDraft(rows: readonly DraftVariation[]): boolean {
  return rows.length === 1 && normalizeMintVariationKind(rows[0]?.kind) === "single";
}

/** Strip client-only `id` before server mint. */
export function toMintVariations(
  rows: readonly DraftVariation[],
): MintVariationInput[] {
  return rows.map(({ id: _id, ...rest }) => ({
    ...rest,
    kind: normalizeMintVariationKind(rest.kind),
  }));
}

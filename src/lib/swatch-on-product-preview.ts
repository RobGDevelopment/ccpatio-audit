/**
 * Pure helpers for synchronized side-by-side zoom/pan and on-product 3D
 * swatch preview. Inspection-only — never baked into export blobs.
 */

export type SwatchZoomMode = "fit" | "1x" | "2x" | "4x";

export type SwatchPanOffset = { x: number; y: number };

export const DEFAULT_SWATCH_PAN: SwatchPanOffset = { x: 0, y: 0 };

export const SWATCH_ZOOM_SCALE: Record<SwatchZoomMode, number> = {
  fit: 1,
  "1x": 1,
  "2x": 2,
  "4x": 4,
};

export type OnProductMaterialClass = "fabric" | "powder" | "stone";

export type OnProductLightingPreset = "showroom_daylight" | "warm_indoor" | "direct_sun";

export const ON_PRODUCT_LIGHTING_PRESETS: ReadonlyArray<{
  id: OnProductLightingPreset;
  label: string;
}> = [
  { id: "showroom_daylight", label: "Showroom Daylight" },
  { id: "warm_indoor", label: "Warm Indoor" },
  { id: "direct_sun", label: "Direct Sun" },
] as const;

export const DEFAULT_ON_PRODUCT_LIGHTING: OnProductLightingPreset = "showroom_daylight";

/** Environment / light intensity knobs for the inspection viewer (not exported). */
export function onProductLightingConfig(preset: OnProductLightingPreset): {
  ambient: number;
  key: number;
  fill: number;
  envIntensity: number;
  keyColor: string;
  fillColor: string;
} {
  switch (preset) {
    case "warm_indoor":
      return {
        ambient: 0.35,
        key: 1.1,
        fill: 0.45,
        envIntensity: 0.55,
        keyColor: "#ffe2c4",
        fillColor: "#c9d4ff",
      };
    case "direct_sun":
      return {
        ambient: 0.2,
        key: 1.85,
        fill: 0.25,
        envIntensity: 0.9,
        keyColor: "#fff4e0",
        fillColor: "#9eb6ff",
      };
    case "showroom_daylight":
    default:
      return {
        ambient: 0.45,
        key: 1.25,
        fill: 0.55,
        envIntensity: 0.7,
        keyColor: "#ffffff",
        fillColor: "#d7e6ff",
      };
  }
}

/**
 * Map Hub finish category / SKU / display name to a representative on-product mesh.
 * Fabric/Sunbrella → cushion · Powder/Aluminum/Steel → frame tube · Dekton/stone → slab.
 */
export function resolveOnProductMaterialClass(input: {
  finishCategory?: string | null;
  sku?: string | null;
  displayName?: string | null;
}): OnProductMaterialClass {
  const cat = (input.finishCategory || "").toLowerCase().trim();
  if (cat === "fabric" || cat === "sunbrella" || cat === "ultraleather") return "fabric";
  if (cat === "powder" || cat === "metal" || cat === "aluminum" || cat === "steel") {
    return "powder";
  }
  if (cat === "dekton" || cat === "stone" || cat === "tabletop" || cat === "sidearm") {
    return "stone";
  }

  const sku = (input.sku || "").toUpperCase();
  if (sku.startsWith("FAB") || sku.startsWith("ULT")) return "fabric";
  if (sku.startsWith("PWD") || sku.startsWith("POW")) return "powder";
  if (sku.startsWith("DKT") || sku.startsWith("DEK")) return "stone";

  const name = (input.displayName || "").toLowerCase();
  if (/sunbrella|fabric|cushion|upholstery|ultraleather|textile/.test(name)) return "fabric";
  if (/powder|aluminum|aluminium|steel|metal|frame/.test(name)) return "powder";
  if (/dekton|stone|tabletop|sidearm|slab|quartz/.test(name)) return "stone";

  return "fabric";
}

export function onProductMaterialLabel(cls: OnProductMaterialClass): string {
  switch (cls) {
    case "powder":
      return "Powder coat / metal frame";
    case "stone":
      return "Dekton / stone slab";
    case "fabric":
    default:
      return "Fabric / cushion";
  }
}

export function zoomModeScale(mode: SwatchZoomMode): number {
  return SWATCH_ZOOM_SCALE[mode] ?? 1;
}

export function isZoomPannable(mode: SwatchZoomMode): boolean {
  return mode !== "fit";
}

export function clampPanOffset(
  pan: SwatchPanOffset,
  opts?: { max?: number },
): SwatchPanOffset {
  const max = opts?.max ?? 400;
  const clamp = (n: number) => Math.max(-max, Math.min(max, Number.isFinite(n) ? n : 0));
  return { x: clamp(pan.x), y: clamp(pan.y) };
}

export function resetSwatchZoomPan(): {
  zoomMode: SwatchZoomMode;
  pan: SwatchPanOffset;
} {
  return { zoomMode: "fit", pan: { ...DEFAULT_SWATCH_PAN } };
}

/**
 * CSS transform for a zoomed compare pane. Fit uses contain (no translate scale).
 * Magnified modes apply translate then scale around center.
 */
export function swatchCompareTransform(
  mode: SwatchZoomMode,
  pan: SwatchPanOffset,
): { transform: string; cursor: string; objectFit: "contain" | "none" } {
  if (mode === "fit") {
    return { transform: "none", cursor: "default", objectFit: "contain" };
  }
  const scale = zoomModeScale(mode);
  const safe = clampPanOffset(pan);
  return {
    transform: `translate(${safe.x}px, ${safe.y}px) scale(${scale})`,
    cursor: "grab",
    objectFit: "none",
  };
}

/** Tile preview uses 2×2 cells so seam + micro-texture are both visible. */
export const SWATCH_TILE_2X2_BACKGROUND_SIZE = "50% 50%";

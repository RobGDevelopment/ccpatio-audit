/**
 * Consumer-facing Woo variation / configuration labels.
 * Always emit full net `L" × W" × H"` (never carton dims, never length-only /
 * height-only). Prepend orientation or stool-height when needed so siblings
 * never collide in the Select Configuration dropdown.
 */

export type VariationLabelDims = {
  lengthIn?: number | string | null;
  widthIn?: number | string | null;
  depthIn?: number | string | null;
  heightIn?: number | string | null;
};

export type VariationLabelInput = VariationLabelDims & {
  globalSku?: string | null;
  orientationMode?: string | null;
  facing?: "Left-Side Facing" | "Right-Side Facing" | string | null;
  heightTier?: "Counter" | "Bar" | "Dining" | string | null;
  productName?: string | null;
};

function num(v: number | string | null | undefined): number | null {
  if (v == null || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function fmtIn(n: number): string {
  return Number.isInteger(n) ? String(n) : String(Number(n.toFixed(2)));
}

/** `84" × 34" × 31"` from Hub net dims (L × W/D × H). */
export function formatNetLwhLabel(dims: VariationLabelDims): string | null {
  const L = num(dims.lengthIn) ?? num(dims.widthIn);
  const W = num(dims.widthIn) ?? num(dims.depthIn);
  const D = num(dims.depthIn);
  const H = num(dims.heightIn);
  if (L == null || H == null) return null;
  const footprint = D != null && D !== W ? D : W;
  if (footprint == null) return null;
  // Prefer L × W × H when width present; else L × D × H.
  const mid = num(dims.widthIn) ?? footprint;
  return `${fmtIn(L)}" × ${fmtIn(mid)}" × ${fmtIn(H)}"`;
}

export function resolveFacingPrefix(input: VariationLabelInput): string | null {
  const mode = String(input.orientationMode ?? "")
    .trim()
    .toUpperCase();
  if (mode === "LS" || mode === "LEFT" || mode === "LEFT_SIDE") {
    return "Left-Side Facing";
  }
  if (mode === "RS" || mode === "RIGHT" || mode === "RIGHT_SIDE") {
    return "Right-Side Facing";
  }
  const sku = String(input.globalSku ?? "").toUpperCase();
  if (/-LS(?:$|-)/.test(sku) || /_LS$/.test(sku)) return "Left-Side Facing";
  if (/-RS(?:$|-)/.test(sku) || /_RS$/.test(sku)) return "Right-Side Facing";
  const facing = String(input.facing ?? "").trim();
  if (/left/i.test(facing)) return "Left-Side Facing";
  if (/right/i.test(facing)) return "Right-Side Facing";
  return null;
}

export function resolveStoolHeightPrefix(
  input: VariationLabelInput,
): string | null {
  const tier = String(input.heightTier ?? "").trim().toLowerCase();
  if (tier === "counter" || tier.startsWith("counter")) return "Counter Height";
  if (tier === "bar" || tier.startsWith("bar")) return "Bar Height";
  if (tier === "dining" || tier.startsWith("dining")) return "Dining Height";

  const sku = String(input.globalSku ?? "").toUpperCase();
  if (/-CNT(?:-|$)/.test(sku) || /\bCNT\b/.test(sku)) return "Counter Height";
  if (/-BAR(?:-|$)/.test(sku) || /\bBAR\b/.test(sku)) return "Bar Height";
  if (/-DIN(?:-|$)/.test(sku)) return "Dining Height";

  const name = String(input.productName ?? "").toLowerCase();
  if (/\bcounter\s+height\b|\bcounter\b/.test(name) && /\bstool\b/.test(name)) {
    return "Counter Height";
  }
  if (/\bbar\s+height\b|\bbar\s*stool\b/.test(name)) return "Bar Height";
  return null;
}

/**
 * Human-readable config label for Mia's parent panel + Woo Select Configuration.
 * Examples:
 * - `Counter Height — 18" × 18" × 24"`
 * - `Left-Side Facing — 84" × 34" × 31"`
 * - `34" × 38" × 33"` (single-SKU simple)
 */
export function formatConsumerVariationLabel(
  input: VariationLabelInput,
): string | null {
  const dims = formatNetLwhLabel(input);
  if (!dims) return null;
  const facing = resolveFacingPrefix(input);
  if (facing) return `${facing} — ${dims}`;
  const stool = resolveStoolHeightPrefix(input);
  if (stool) return `${stool} — ${dims}`;
  return dims;
}

/**
 * When a parent has only 1 active phase_1 SKU → sync as simple (no dropdown).
 * Multi-variation → use Select Configuration only (prune legacy Select Size).
 */
export function resolvePhase1CommerceShape(phase1Count: number): {
  productType: "simple" | "variable";
  emitSelectConfiguration: boolean;
  pruneSelectSize: boolean;
} {
  if (phase1Count <= 1) {
    return {
      productType: "simple",
      emitSelectConfiguration: false,
      pruneSelectSize: true,
    };
  }
  return {
    productType: "variable",
    emitSelectConfiguration: true,
    pruneSelectSize: true,
  };
}

/**
 * Pure helpers for Tab 2 Pattern Repeat column rendering.
 * Striped/patterned finishes get compact W×H inputs; all others get muted pills.
 */

import {
  ecommerceFinishBySku,
  type EcommerceFinishDefinition,
} from "@/server/ecommerce/ecommerce-32-finish-roster";

export type PatternRepeatPillKind = "solid_no_repeat" | "full_slab" | "solid_coat";

export type PatternRepeatUiMode =
  | { mode: "inputs" }
  | { mode: "pill"; kind: PatternRepeatPillKind; label: string };

const PILL_LABELS: Record<PatternRepeatPillKind, string> = {
  solid_no_repeat: "Solid — No Repeat",
  full_slab: "Full Slab",
  solid_coat: "Solid Coat",
};

/** True when roster (or explicit flags) say this finish is striped / patterned. */
export function isStripedOrPatternedFinish(input: {
  sku: string;
  patternRepeatWIn?: number | null;
  patternRepeatHIn?: number | null;
  patternMode?: "solid" | "striped" | null;
  def?: EcommerceFinishDefinition | null;
}): boolean {
  if (input.patternMode === "striped") return true;
  if (input.patternMode === "solid") return false;
  const def = input.def ?? ecommerceFinishBySku(input.sku) ?? null;
  if (def?.patternRepeatIn != null) return true;
  const w = input.patternRepeatWIn;
  const h = input.patternRepeatHIn;
  if (w != null && h != null && w > 0 && h > 0) {
    // Ultraleather / powder / dekton never use repeat inputs even if stale dims linger.
    if (def?.family === "ultraleather" || def?.category === "powder" || def?.category === "dekton") {
      return false;
    }
    return true;
  }
  return false;
}

export function patternRepeatPillKind(input: {
  sku: string;
  finishCategory?: "fabric" | "powder" | "dekton" | string | null;
  def?: EcommerceFinishDefinition | null;
}): PatternRepeatPillKind {
  const def = input.def ?? ecommerceFinishBySku(input.sku) ?? null;
  const cat = (input.finishCategory ?? def?.category ?? "").toLowerCase();
  if (cat === "dekton" || def?.family === "dekton") return "full_slab";
  if (cat === "powder" || def?.family === "powder") return "solid_coat";
  return "solid_no_repeat";
}

/** Resolve whether Tab 2 should render W×H inputs or a compact muted pill. */
export function resolvePatternRepeatUi(input: {
  sku: string;
  finishCategory?: "fabric" | "powder" | "dekton" | string | null;
  patternRepeatWIn?: number | null;
  patternRepeatHIn?: number | null;
  patternMode?: "solid" | "striped" | null;
}): PatternRepeatUiMode {
  const def = ecommerceFinishBySku(input.sku) ?? null;
  if (
    isStripedOrPatternedFinish({
      sku: input.sku,
      patternRepeatWIn: input.patternRepeatWIn,
      patternRepeatHIn: input.patternRepeatHIn,
      patternMode: input.patternMode,
      def,
    })
  ) {
    return { mode: "inputs" };
  }
  const kind = patternRepeatPillKind({
    sku: input.sku,
    finishCategory: input.finishCategory,
    def,
  });
  return { mode: "pill", kind, label: PILL_LABELS[kind] };
}

/** Compact spinner-free numeric input classes for Tab 2 / Tab 4. */
export const COMPACT_NUM_INPUT =
  "w-16 h-8 text-center [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none";

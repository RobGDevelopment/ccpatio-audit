/**
 * Dedicated Cantilever Umbrella finish profile (Phase II ready).
 * Frame: Carbon / Titanium · Canopy: Ecru / Black / White.
 * Helper copy: "Contact CC Patio for additional colors"
 * Applies to FIN-CAN-UMB (+ umbrella family SKUs); rows stay launch_phase=later.
 */

export const UMBRELLA_CANTILEVER_FINISH_PROFILE = "umbrella_cantilever" as const;

export const UMBRELLA_CANTILEVER_HELPER_COPY =
  "Contact CC Patio for additional colors";

export const UMBRELLA_CANTILEVER_FRAME_COLORS = [
  "Carbon",
  "Titanium",
] as const;

export const UMBRELLA_CANTILEVER_CANOPY_COLORS = [
  "Ecru",
  "Black",
  "White",
] as const;

export type UmbrellaCantileverFinishManifest = {
  profile: typeof UMBRELLA_CANTILEVER_FINISH_PROFILE;
  frameColors: readonly string[];
  canopyColors: readonly string[];
  helperCopy: string;
  /** Never emit the 32 furniture finishes for this profile. */
  useFurniture32Finishes: false;
};

export function isCantileverUmbrellaSku(sku: string | null | undefined): boolean {
  const s = String(sku ?? "")
    .trim()
    .toUpperCase();
  if (!s) return false;
  if (s === "FIN-CAN-UMB" || s.startsWith("FIN-CAN-UMB")) return true;
  if (/-CAN-UMB(?:-|$)/.test(s)) return true;
  return false;
}

export function isUmbrellaFamilySku(sku: string | null | undefined): boolean {
  const s = String(sku ?? "")
    .trim()
    .toUpperCase();
  if (!s) return false;
  if (isCantileverUmbrellaSku(s)) return true;
  if (s === "FIN-MLN-UMB" || s === "FIN-TJM-UMB") return true;
  return /-UMB(?:-|$)/.test(s);
}

export function resolveUmbrellaCantileverFinishManifest(input: {
  globalSku?: string | null;
  productName?: string | null;
}): UmbrellaCantileverFinishManifest | null {
  const sku = input.globalSku;
  const name = String(input.productName ?? "").toLowerCase();
  if (
    isCantileverUmbrellaSku(sku) ||
    /\bcantilever\b/.test(name) ||
    (isUmbrellaFamilySku(sku) && /\bcantilever\b/.test(name))
  ) {
    return {
      profile: UMBRELLA_CANTILEVER_FINISH_PROFILE,
      frameColors: [...UMBRELLA_CANTILEVER_FRAME_COLORS],
      canopyColors: [...UMBRELLA_CANTILEVER_CANOPY_COLORS],
      helperCopy: UMBRELLA_CANTILEVER_HELPER_COPY,
      useFurniture32Finishes: false,
    };
  }
  return null;
}

/** Preserve Hub 32-finish roster order when emitting WAPF / swatch fields. */
export function preserveCanonicalFinishSortOrder<T extends { sku?: string | null }>(
  finishes: readonly T[],
  canonicalSkuOrder: readonly string[],
): T[] {
  const rank = new Map(canonicalSkuOrder.map((sku, i) => [sku.toUpperCase(), i]));
  return [...finishes].sort((a, b) => {
    const ak = String(a.sku ?? "")
      .trim()
      .toUpperCase();
    const bk = String(b.sku ?? "")
      .trim()
      .toUpperCase();
    const ar = rank.has(ak) ? rank.get(ak)! : Number.MAX_SAFE_INTEGER;
    const br = rank.has(bk) ? rank.get(bk)! : Number.MAX_SAFE_INTEGER;
    if (ar !== br) return ar - br;
    return ak.localeCompare(bk);
  });
}

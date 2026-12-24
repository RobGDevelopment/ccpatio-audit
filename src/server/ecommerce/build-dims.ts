/**
 * Build-dimension inference, freight derivation, and archetype classification.
 * Pure functions — no DB, no I/O.
 */

export type ProductArchetype =
  | "seating"
  | "sectional"
  | "daybed"
  | "lounger"
  | "table"
  | "fire_table"
  | "pool"
  | "heater_lamp"
  | "umbrella"
  | "pillow_accessory";

export type GeometryShape = "rectangular" | "square" | "round" | "curved";

export type HeightTier = "Coffee" | "Side" | "Dining" | "Counter" | "Bar";

// ── Archetype inference ───────────────────────────────────────────

/** Infer product archetype from name, SKU, and collection heuristics. */
export function inferProductArchetype(input: {
  productName?: string | null;
  globalSku?: string | null;
  collectionLabel?: string | null;
}): ProductArchetype {
  const hay = `${input.productName ?? ""} ${input.globalSku ?? ""} ${input.collectionLabel ?? ""}`.toUpperCase();

  if (/\bUMBRELLA\b|\bCANTILEVER\b/.test(hay)) return "umbrella";
  if (/\bHEATER\b|\bLAMP\b|\bKINDLE\s*LIVING\b/.test(hay)) return "heater_lamp";
  if (/\bPOOL\b|\bTROPICS\b/.test(hay) && !/\bSOFA\b|\bCHAIR\b|\bSECTION/.test(hay)) return "pool";
  if (/\bPILLOW\b|\bACCESSOR/.test(hay) || /\bCOVER\b|\bWEIGHT\b|\bDOLLY\b/.test(hay)) return "pillow_accessory";
  if (/\bFIRE\s*TABLE\b|\bFIRE\s*PIT\b/.test(hay)) return "fire_table";
  if (/\bTABLE\b|\bDEKTON\b/.test(hay)) return "table";
  if (/\bDAYBED\b/.test(hay)) return "daybed";
  if (/\bLOUNGER\b|\bLAY['']?D\b|\bFREELO\b|\bSHAYZ\b|\bWOOSAH\b|\bMOON\b/.test(hay)) return "lounger";
  if (/\bSECTION(?:AL)?\b|\bARMLESS\b|\bCORNER\s+(?:SOFA|CHAIR|PIECE)\b/.test(hay)) return "sectional";
  if (
    /\bSOFA\b|\bLOVESEAT\b|\bCLUB\b|\bCHAIR\b|\bSWIVEL\b|\bOTTOMAN\b|\bBENCH\b|\bBARSTOOL\b|\bSWING\b|\bCHAISE\b|\bBOOTH\b|\bDIN-BTH\b|\bDINING\s+BOOTH\b/.test(
      hay,
    )
  ) {
    return "seating";
  }
  return "seating";
}

// ── Geometry shape ────────────────────────────────────────────────

/** Infer geometry shape from name, SKU, and dimension hints. */
export function inferGeometryShape(input: {
  productName?: string | null;
  globalSku?: string | null;
  diameterIn?: number | null;
  widthIn?: number | null;
  depthIn?: number | null;
}): GeometryShape {
  const hay = `${input.productName ?? ""} ${input.globalSku ?? ""}`.toUpperCase();
  if (/\bROUND\b|\bDIAMETER\b|\bCIRCULAR\b/.test(hay)) return "round";
  if (/\bCURVE[D]?\b|\bARCH\b/.test(hay)) return "curved";
  if (input.diameterIn != null && input.diameterIn > 0) return "round";
  const w = input.widthIn ?? 0;
  const d = input.depthIn ?? 0;
  if (w > 0 && d > 0 && Math.abs(w - d) < 0.5) return "square";
  return "rectangular";
}

// ── Diameter / radius sync ────────────────────────────────────────

/** Sync diameter ↔ radius when one side is edited. Returns both plus W/D equivalents. */
export function syncDiameterRadius(input: {
  diameterIn?: number | null;
  radiusIn?: number | null;
  changed: "diameter" | "radius";
}): { diameterIn: number; radiusIn: number; overallWidthIn: number; overallDepthIn: number } {
  if (input.changed === "diameter") {
    const d = input.diameterIn ?? 0;
    return {
      diameterIn: d,
      radiusIn: Math.round((d / 2) * 100) / 100,
      overallWidthIn: d,
      overallDepthIn: d,
    };
  }
  const r = input.radiusIn ?? 0;
  const d = r * 2;
  return {
    diameterIn: Math.round(d * 100) / 100,
    radiusIn: r,
    overallWidthIn: Math.round(d * 100) / 100,
    overallDepthIn: Math.round(d * 100) / 100,
  };
}

// ── Packaging tare ────────────────────────────────────────────────

/** Unit packaging tare: max(8, round(net × 0.12)). Never the stale 45 lb flat. */
export function unitPackagingTareLb(netWeightLbs: number): number {
  if (!Number.isFinite(netWeightLbs) || netWeightLbs <= 0) return 8;
  return Math.max(8, Math.round(netWeightLbs * 0.12));
}

/**
 * Prefer portal / catalog_ship_profiles dims over legacy FGC text when both exist.
 * Manual freight edits in PortalProductDrawer write ship profiles — those must win the roster.
 */
export function preferShipOverLegacyDim(
  legacyVal: string | null | undefined,
  shipVal: string | number | null | undefined,
): string | null {
  if (shipVal != null && shipVal !== "") {
    const n = typeof shipVal === "number" ? shipVal : Number(shipVal);
    if (Number.isFinite(n) && n > 0) {
      return n % 1 === 0 ? String(n) : String(Number(n.toFixed(2)));
    }
  }
  const t = legacyVal?.trim();
  return t ? t : null;
}

// ── Freight derivation ────────────────────────────────────────────

export type FreightDerived = {
  lengthIn: number;
  widthIn: number;
  heightIn: number;
  weightLb: number;
  freightAutoDerived: true;
  exceedsLtlEnvelope: boolean;
};

/**
 * Derive crated freight dims from build (overall) dims.
 * L = max(W,D)+4, W = min(W,D)+4, H = H+4 (or diameter+4 for round).
 * Weight = net + unitPackagingTareLb.
 * Exceeds LTL if L>90 or W>40 or H>45.
 */
export function deriveFreightFromBuildDims(input: {
  overallWidthIn?: number | null;
  overallDepthIn?: number | null;
  overallHeightIn?: number | null;
  diameterIn?: number | null;
  netWeightLbs?: number | null;
}): FreightDerived {
  const ow = input.overallWidthIn ?? 0;
  const od = input.overallDepthIn ?? 0;
  const oh = input.overallHeightIn ?? 0;
  const diam = input.diameterIn ?? 0;
  const net = input.netWeightLbs ?? 0;

  // For round items, use diameter as both W and D
  const effectiveW = diam > 0 ? diam : ow;
  const effectiveD = diam > 0 ? diam : od;

  const lengthIn = Math.max(effectiveW, effectiveD) + 4;
  const widthIn = Math.min(effectiveW, effectiveD) + 4;
  const heightIn = (oh > 0 ? oh : diam > 0 ? diam : 0) + 4;
  const weightLb = net + unitPackagingTareLb(net);

  return {
    lengthIn: Math.round(lengthIn),
    widthIn: Math.round(widthIn),
    heightIn: Math.round(heightIn),
    weightLb: Math.round(weightLb),
    freightAutoDerived: true,
    exceedsLtlEnvelope: lengthIn > 90 || widthIn > 40 || heightIn > 45,
  };
}

// ── Phase 0d: net vs crated ship-profile basis ───────────────────

/** `deriveFreightFromBuildDims` pads each side by this much; crated − this = net build. */
export const FREIGHT_CRATE_PAD_IN = 4;

export type ShipProfileDimsBasis = "net" | "crated";
export type ShipProfileBasisReason = "freight_auto_derived" | "build_plus_4" | "sku_plus_4" | "net";

/**
 * `FEDEX_SHIP_PROFILE_BASIS_MODE`: `auto` (default) rebases crated ship profiles to net before the
 * packaging solver pads them once; `legacy_double_pad` restores the pre-0d behavior (rollback).
 */
export type ShipProfileBasisMode = "auto" | "legacy_double_pad";

export function shipProfileBasisMode(
  raw: string | null | undefined = typeof process !== "undefined"
    ? process.env.FEDEX_SHIP_PROFILE_BASIS_MODE
    : undefined,
): ShipProfileBasisMode {
  return String(raw ?? "").trim().toLowerCase() === "legacy_double_pad" ? "legacy_double_pad" : "auto";
}

const near = (a: number, b: number) => Math.abs(a - b) <= 0.51;
const posNum = (v: unknown): number | null => {
  if (v == null || v === "") return null;
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) && n > 0 ? n : null;
};

/** `…-42X56` / `…-84X84-RND` footprint tokens (first `NxN` pair), long side first. */
export function skuFootprintTokens(sku: string | null | undefined): { long: number; short: number } | null {
  const m = /(?:^|-)(\d{2,3}(?:\.\d+)?)X(\d{2,3}(?:\.\d+)?)(?:-|$|X)/i.exec(String(sku ?? "").trim());
  if (!m) return null;
  const a = Number(m[1]);
  const b = Number(m[2]);
  return { long: Math.max(a, b), short: Math.min(a, b) };
}

/**
 * Is this `catalog_ship_profiles` row already crated (build + 4 on each side)?
 * - `freight_auto_derived = true` → crated (written by `deriveFreightFromBuildDims`).
 * - L/W/H equal build + 4 (long side = max(W,D) + 4) → crated.
 * - footprint equals the SKU's `NxN` size + 4 → crated (rows whose `overall_*_in` is blank).
 * Anything else (operator-entered freight) is treated as net, which is what the solver expects.
 */
export function resolveShipProfileDimsBasis(input: {
  freightAutoDerived?: boolean | null;
  shipLengthIn?: unknown;
  shipWidthIn?: unknown;
  shipHeightIn?: unknown;
  overallWidthIn?: unknown;
  overallDepthIn?: unknown;
  overallHeightIn?: unknown;
  diameterIn?: unknown;
  globalSku?: string | null;
}): { basis: ShipProfileDimsBasis; reason: ShipProfileBasisReason } {
  if (input.freightAutoDerived === true) return { basis: "crated", reason: "freight_auto_derived" };
  const sl = posNum(input.shipLengthIn);
  const sw = posNum(input.shipWidthIn);
  const sh = posNum(input.shipHeightIn);
  if (sl == null || sw == null) return { basis: "net", reason: "net" };
  const shipLong = Math.max(sl, sw);
  const shipShort = Math.min(sl, sw);
  const diam = posNum(input.diameterIn);
  const w = diam ?? posNum(input.overallWidthIn);
  const d = diam ?? posNum(input.overallDepthIn);
  const h = posNum(input.overallHeightIn) ?? diam;
  if (
    w != null &&
    d != null &&
    near(shipLong, Math.max(w, d) + FREIGHT_CRATE_PAD_IN) &&
    near(shipShort, Math.min(w, d) + FREIGHT_CRATE_PAD_IN) &&
    (h == null || sh == null || near(sh, h + FREIGHT_CRATE_PAD_IN))
  ) {
    return { basis: "crated", reason: "build_plus_4" };
  }
  const t = skuFootprintTokens(input.globalSku);
  if (t && near(shipLong, t.long + FREIGHT_CRATE_PAD_IN) && near(shipShort, t.short + FREIGHT_CRATE_PAD_IN)) {
    return { basis: "crated", reason: "sku_plus_4" };
  }
  return { basis: "net", reason: "net" };
}

/** Crated side → net side (never below 1"). */
export function netSideFromCratedIn(cratedIn: number): number {
  return Math.max(1, Math.round((cratedIn - FREIGHT_CRATE_PAD_IN) * 100) / 100);
}

/**
 * Inverse of `weight = round(net + unitPackagingTareLb(net))` for auto-derived ship weights.
 * Returns the integer net weight that reproduces `grossLb`, else `grossLb − 8` (the minimum tare).
 */
export function netWeightFromDerivedFreightLb(grossLb: number): number {
  if (!Number.isFinite(grossLb) || grossLb <= 8) return Math.max(0, grossLb);
  const target = Math.round(grossLb);
  for (let net = Math.max(1, Math.floor(target / 1.12) - 3); net <= target; net += 1) {
    if (Math.round(net + unitPackagingTareLb(net)) === target) return net;
  }
  return Math.max(1, target - 8);
}

/**
 * True when Woo `dimensions` look like crate size: footprint = SKU size + 4, or = Hub build + 4,
 * or equal to a crated ship profile. "Use Woo" backfill and hydrate must never copy these into
 * `finished_goods_catalog.overall_*_in` (that compounds to +8 on the next freight derive).
 */
export function wooDimsLookCrated(input: {
  globalSku?: string | null;
  lengthIn?: unknown;
  widthIn?: unknown;
  overallWidthIn?: unknown;
  overallDepthIn?: unknown;
  ship?: { lengthIn?: unknown; widthIn?: unknown; basis?: ShipProfileDimsBasis | null } | null;
}): boolean {
  const l = posNum(input.lengthIn);
  const w = posNum(input.widthIn);
  if (l == null || w == null) return false;
  const long = Math.max(l, w);
  const short = Math.min(l, w);
  const t = skuFootprintTokens(input.globalSku);
  if (t && near(long, t.long + FREIGHT_CRATE_PAD_IN) && near(short, t.short + FREIGHT_CRATE_PAD_IN)) return true;
  const ow = posNum(input.overallWidthIn);
  const od = posNum(input.overallDepthIn);
  if (ow != null && od != null && near(long, Math.max(ow, od) + FREIGHT_CRATE_PAD_IN) && near(short, Math.min(ow, od) + FREIGHT_CRATE_PAD_IN)) {
    return true;
  }
  const sl = posNum(input.ship?.lengthIn);
  const sw = posNum(input.ship?.widthIn);
  return (
    input.ship?.basis === "crated" &&
    sl != null &&
    sw != null &&
    near(long, Math.max(sl, sw)) &&
    near(short, Math.min(sl, sw))
  );
}

const dimText = (n: number | null): string | null =>
  n == null ? null : n % 1 === 0 ? String(n) : String(Number(n.toFixed(2)));

/**
 * Phase 0d roster rule: product display / Woo `dimensions` / size labels are NET build dims.
 * - Net-basis ship profile (operator freight entry) still wins, as before.
 * - Crated ship profile never reaches the product: build `overall_*_in` first, then legacy FGC
 *   text (unless it is itself the crate size), then crate − 4 (rows whose build dims are blank).
 * - Auto-derived ship weight is net + carton tare: FGC weight first, else the tare is removed.
 */
export function resolveRosterNetDims(input: {
  legacyLength?: string | null;
  legacyDepth?: string | null;
  legacyHeight?: string | null;
  legacyWeight?: string | null;
  overallWidthIn?: unknown;
  overallDepthIn?: unknown;
  overallHeightIn?: unknown;
  diameterIn?: unknown;
  netWeightLbs?: unknown;
  shipLengthIn?: unknown;
  shipWidthIn?: unknown;
  shipHeightIn?: unknown;
  shipWeightLb?: unknown;
  freightAutoDerived?: boolean | null;
  globalSku?: string | null;
}): {
  length: string | null;
  depth: string | null;
  height: string | null;
  weight: string | null;
  basis: ShipProfileDimsBasis;
  reason: ShipProfileBasisReason;
} {
  const { basis, reason } = resolveShipProfileDimsBasis(input);
  if (basis === "net") {
    return {
      length: preferShipOverLegacyDim(input.legacyLength, input.shipLengthIn as string | number | null),
      depth: preferShipOverLegacyDim(input.legacyDepth, input.shipWidthIn as string | number | null),
      height: preferShipOverLegacyDim(input.legacyHeight, input.shipHeightIn as string | number | null),
      weight: preferShipOverLegacyDim(input.legacyWeight, input.shipWeightLb as string | number | null),
      basis,
      reason,
    };
  }
  const sl = posNum(input.shipLengthIn);
  const sw = posNum(input.shipWidthIn);
  const sh = posNum(input.shipHeightIn);
  const shipLong = sl != null && sw != null ? Math.max(sl, sw) : sl ?? sw;
  const shipShort = sl != null && sw != null ? Math.min(sl, sw) : null;
  const diam = posNum(input.diameterIn);
  const ow = posNum(input.overallWidthIn) ?? diam;
  const od = posNum(input.overallDepthIn) ?? diam;
  const oh = posNum(input.overallHeightIn);
  const isCrateValue = (text: string | null | undefined, crated: number | null) => {
    const v = parseFgcTextDim(text ?? null);
    return v != null && crated != null && near(v, crated);
  };
  // Legacy FGC text that is a copy of the crate (both footprint sides equal the crate) is not
  // net size. One side alone can coincide legitimately (a 42 × 46 piece crates to 50 × 46).
  const legacyFootprintIsCrate =
    (isCrateValue(input.legacyLength, shipLong) && isCrateValue(input.legacyDepth, shipShort)) ||
    (isCrateValue(input.legacyLength, shipShort) && isCrateValue(input.legacyDepth, shipLong));
  const legacy = (text: string | null | undefined, isCrate: boolean) => {
    const t = text?.trim();
    return t && !isCrate ? t : null;
  };
  // Legacy FGC `length` = overall width, `depth` = overall depth (mirrorBuildDimsToFgcText).
  // Without build dims, keep the legacy roster pairing: length ↔ crate long side, depth ↔ short side.
  const length =
    dimText(ow) ??
    legacy(input.legacyLength, legacyFootprintIsCrate) ??
    dimText(shipLong != null ? netSideFromCratedIn(shipLong) : null);
  const depth =
    dimText(od) ??
    legacy(input.legacyDepth, legacyFootprintIsCrate) ??
    dimText(shipShort != null ? netSideFromCratedIn(shipShort) : null);
  const height =
    dimText(oh) ??
    legacy(input.legacyHeight, isCrateValue(input.legacyHeight, sh)) ??
    dimText(sh != null && sh > FREIGHT_CRATE_PAD_IN ? netSideFromCratedIn(sh) : null);
  // Weight: only an auto-derived ship weight is net + carton tare. An operator-entered ship
  // weight (e.g. Mia's 40 lb Bravada Ottoman 22×30 over a stale "70 lbs") still wins, as before.
  const shipWt = posNum(input.shipWeightLb);
  const weight =
    reason === "freight_auto_derived"
      ? dimText(posNum(input.netWeightLbs)) ??
        (input.legacyWeight?.trim() || null) ??
        (shipWt != null ? dimText(netWeightFromDerivedFreightLb(shipWt)) : null)
      : preferShipOverLegacyDim(input.legacyWeight, input.shipWeightLb as string | number | null);
  return { length, depth, height, weight, basis, reason };
}

// ── Dimension text parsing ────────────────────────────────────────

/** Parse inch value from legacy FGC text like `22"`, `42`, `22 in`. */
export function parseFgcTextDim(text: string | null | undefined): number | null {
  if (!text || !text.trim()) return null;
  const cleaned = text.trim().replace(/[""″]/g, '"');
  const m = cleaned.match(/^(\d+(?:\.\d+)?)\s*(?:"|in(?:ch(?:es)?)?)?$/i);
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/**
 * Leading positive number from a Hub weight cell. `finished_goods_catalog.weight`
 * is free text and Katana reconcile writes unit suffixes (`"73 lbs"`), so
 * `Number()` alone yields NaN. Same contract as D1 `parseWeightLb`.
 */
export function parseWeightLb(value: unknown): number | null {
  if (value == null) return null;
  if (typeof value === "number") return Number.isFinite(value) && value > 0 ? value : null;
  const match = String(value).replace(/,/g, "").match(/\d*\.?\d+/);
  if (!match) return null;
  const n = parseFloat(match[0]);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** cm → inches (1 in = 2.54 cm). */
export function cmToInches(cm: number): number {
  return Math.round((cm / 2.54) * 100) / 100;
}

/**
 * Extract dimension tokens from a SKU or product name.
 * - `22X42X16` → {width:22, depth:42, height:16}
 * - `64 Diameter` → {diameter:64}
 * - `d15cm` → {diameter:5.91}
 */
export function parseSkuDimTokens(
  skuOrName: string,
): { width?: number; depth?: number; height?: number; diameter?: number } | null {
  const s = skuOrName.trim().toUpperCase();
  if (!s) return null;

  // Metric diameter: d15cm
  const metric = /\bD(\d+(?:\.\d+)?)CM\b/i.exec(s);
  if (metric) {
    return { diameter: cmToInches(Number(metric[1])) };
  }

  // Imperial diameter: `64 DIAMETER` / `64" DIAMETER`
  const impDiam = /\b(\d+(?:\.\d+)?)\s*"?\s*DIAMETER\b/i.exec(s);
  if (impDiam) {
    return { diameter: Number(impDiam[1]) };
  }

  // WxDxH or WxD (strip inch marks first)
  const cleaned = s.replace(/["″""]/g, "");
  const triple = cleaned.match(/\b(\d+(?:\.\d+)?)\s*X\s*(\d+(?:\.\d+)?)\s*X\s*(\d+(?:\.\d+)?)\b/);
  if (triple) {
    return {
      width: Number(triple[1]),
      depth: Number(triple[2]),
      height: Number(triple[3]),
    };
  }
  const pair = cleaned.match(/\b(\d+(?:\.\d+)?)\s*X\s*(\d+(?:\.\d+)?)\b/);
  if (pair) {
    return { width: Number(pair[1]), depth: Number(pair[2]) };
  }

  return null;
}

/** Format an inch value for legacy FGC text columns (e.g. `22"`). Null-safe. */
export function formatFgcTextDim(inches: number | null | undefined): string | null {
  if (inches == null || !Number.isFinite(inches) || inches <= 0) return null;
  const rounded = Math.round(inches * 10) / 10;
  return rounded % 1 === 0 ? `${rounded}"` : `${rounded}"`;
}

/** Mirror build dims to legacy FGC text fields. */
export function mirrorBuildDimsToFgcText(build: Partial<{
  overallWidthIn: number | null;
  overallDepthIn: number | null;
  overallHeightIn: number | null;
  seatHeightIn: number | null;
  armHeightIn: number | null;
  backHeightIn: number | null;
  tableHeightIn: number | null;
  netWeightLbs: number | null;
}>): {
  length?: string;
  depth?: string;
  height?: string;
  sit_height?: string;
  back_height?: string;
  arm_height?: string;
  weight?: string;
} {
  const out: Record<string, string> = {};
  const w = formatFgcTextDim(build.overallWidthIn);
  if (w) out.length = w;
  const d = formatFgcTextDim(build.overallDepthIn);
  if (d) out.depth = d;
  const h = formatFgcTextDim(build.overallHeightIn ?? build.tableHeightIn);
  if (h) out.height = h;
  const sh = formatFgcTextDim(build.seatHeightIn);
  if (sh) out.sit_height = sh;
  const bh = formatFgcTextDim(build.backHeightIn);
  if (bh) out.back_height = bh;
  const ah = formatFgcTextDim(build.armHeightIn);
  if (ah) out.arm_height = ah;
  const wt = build.netWeightLbs;
  if (wt != null && Number.isFinite(wt) && wt > 0) {
    out.weight = `${Math.round(wt)} lbs`;
  }
  return out;
}

// ── Archetype completeness ────────────────────────────────────────

/** True when minimum build dimensions are present for the archetype. */
export function archetypeRequiredBuildComplete(
  archetype: ProductArchetype,
  dims: Partial<{
    overallWidthIn: number | null;
    overallDepthIn: number | null;
    overallHeightIn: number | null;
    diameterIn: number | null;
    netWeightLbs: number | null;
    seatHeightIn: number | null;
    tableHeightIn: number | null;
  }>,
): boolean {
  const hasW = pos(dims.overallWidthIn);
  const hasD = pos(dims.overallDepthIn);
  const hasH = pos(dims.overallHeightIn);
  const hasDiam = pos(dims.diameterIn);
  const hasWeight = pos(dims.netWeightLbs);

  switch (archetype) {
    case "seating":
    case "sectional":
    case "daybed":
      return (hasW && hasD && hasH && hasWeight) || (hasDiam && hasH && hasWeight);
    case "lounger":
      return (hasW && hasD && hasWeight) || (hasDiam && hasWeight);
    case "table":
    case "fire_table":
      return ((hasW && hasD) || hasDiam) && hasWeight && (hasH || pos(dims.tableHeightIn));
    case "umbrella":
      return hasDiam || (hasW && hasD);
    case "heater_lamp":
    case "pool":
      return hasWeight;
    case "pillow_accessory":
      return hasW && hasD;
    default:
      return hasW && hasD && hasH && hasWeight;
  }
}

/** Only table and fire_table allow a tabletop slot. */
export function allowsTableTopSlot(archetype: ProductArchetype): boolean {
  return archetype === "table" || archetype === "fire_table";
}

// ── private ──

function pos(v: number | null | undefined): boolean {
  return v != null && Number.isFinite(v) && v > 0;
}

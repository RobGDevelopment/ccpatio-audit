/**
 * Packet 1.1 / 1.2 physical packaging + NMFC density solver.
 *
 * `catalog_ship_profiles` stores NET uncrated furniture dims + `weight_lb`.
 * This module turns net units into packaged handling units (crates, chair
 * stacks, skids, boxed accessories) with tare, then classes each handling
 * unit by post-packaging density (PCF → NMFC 70–250) with commodity floors.
 *
 * Pure + deterministic (no DB / network) so quote, backfill and tests share
 * one implementation.
 *
 * Phase 0d: most profiles are NOT net. `deriveFreightFromBuildDims` writes crated dims
 * (build + 4 per side) and net + carton tare. Units tagged `dimsBasis: "crated"` are rebased
 * to net (− 4 per side, carton tare removed for auto-derived weights) before packaging, so the
 * crate / skid / stack padding below is applied exactly once.
 * `FEDEX_SHIP_PROFILE_BASIS_MODE=legacy_double_pad` restores the old behavior (rollback).
 */
import {
  netSideFromCratedIn,
  netWeightFromDerivedFreightLb,
  shipProfileBasisMode,
  type ShipProfileBasisMode,
  type ShipProfileDimsBasis,
} from "@/server/ecommerce/build-dims";

export type PackagingArchetype =
  | "CRATED_STONE_TABLE"
  | "STACKABLE_SEATING"
  | "DEEP_SEATING_CLUB"
  | "OVERSIZED_FRAME_BOOTH"
  | "BOXED_3P_ACCESSORY"
  | "PARCEL_ACCESSORY"
  | "NOT_SHIPPED";

export type CommodityGroup =
  | "STONE_TOP_TABLE" // NMFC 079300 crated stone + metal furniture
  | "SU_WELDED_ALUMINUM" // NMFC 079020 / 079300 set-up welded seating / booths
  | "KD_HEATER_APPLIANCE" // NMFC 026520 / 061980 boxed patio heaters
  | "KD_UMBRELLA_BASE" // NMFC 188560 stone / steel umbrella bases
  | "KD_ACCESSORY_PARCEL"; // boxed covers / pillows / add-on hardware

export type NmfcClass = "70" | "85" | "92.5" | "100" | "125" | "150" | "175" | "250";

export const COMMODITY_MIN_CLASS_FLOOR: Readonly<Record<CommodityGroup, number>> = {
  STONE_TOP_TABLE: 85,
  SU_WELDED_ALUMINUM: 150,
  KD_HEATER_APPLIANCE: 85,
  KD_UMBRELLA_BASE: 70,
  KD_ACCESSORY_PARCEL: 100,
};

/** Liftgate roll-up door clearance cap for stacked seating pallets. */
export const STACK_MAX_HEIGHT_IN = 84;
export const STACK_MAX_CHAIRS_PER_STACK = 4;
export const STACK_MAX_CHAIRS_PER_PALLET = 8;
/** Dekton 12–20 mm stone sidearm inset + weld bracket, per arm. */
export const DEKTON_SIDEARM_LB_PER_ARM = 9;
/** Co-loaded light add-ons never contribute less than this (never 0 lb / divide-by-zero cube). */
export const LIGHT_ADDON_MIN_COLOAD_LB = 2;
/** Standalone accessory-only shipment floor (one carton). */
export const STANDALONE_ACCESSORY_MIN_LB = 12;
export const STANDALONE_ACCESSORY_DIMS_IN = { lengthIn: 24, widthIn: 20, heightIn: 12 } as const;

export type PackagingInputUnit = {
  /** SKU as requested (for traceability). */
  sku: string;
  /** Canonical Hub SKU used for archetype rules. */
  canonicalSku: string;
  lengthIn: number;
  widthIn: number;
  heightIn: number;
  weightLb: number;
  shipMode: "ltl" | "parcel" | "white_glove_only" | "not_shipped";
  usedFallbackDims?: boolean;
  productName?: string | null;
  /** Phase 0d: `crated` when the ship profile already carries the +4" crate (see build-dims). */
  dimsBasis?: ShipProfileDimsBasis;
  /** Phase 0d: `derived_gross` when `weightLb` is an auto-derived net + carton tare. */
  weightBasis?: "net" | "derived_gross";
};

/**
 * Phase 0d: rebase an already-crated ship profile to net so the solver pads it once.
 * Net units (and every unit in `legacy_double_pad` mode) pass through unchanged.
 */
export function toNetPackagingUnit(
  unit: PackagingInputUnit,
  mode: ShipProfileBasisMode = shipProfileBasisMode(),
): PackagingInputUnit {
  if (mode === "legacy_double_pad") return unit;
  const crated = unit.dimsBasis === "crated" && unit.shipMode !== "not_shipped";
  const grossWeight = unit.weightBasis === "derived_gross" && unit.shipMode !== "not_shipped";
  if (!crated && !grossWeight) return unit;
  return {
    ...unit,
    ...(crated
      ? {
          lengthIn: safeNum(unit.lengthIn) > 0 ? netSideFromCratedIn(unit.lengthIn) : unit.lengthIn,
          widthIn: safeNum(unit.widthIn) > 0 ? netSideFromCratedIn(unit.widthIn) : unit.widthIn,
          heightIn: safeNum(unit.heightIn) > 0 ? netSideFromCratedIn(unit.heightIn) : unit.heightIn,
        }
      : {}),
    ...(grossWeight && safeNum(unit.weightLb) > 0 ? { weightLb: netWeightFromDerivedFreightLb(unit.weightLb) } : {}),
    dimsBasis: "net",
    weightBasis: "net",
  };
}

export type HandlingUnit = {
  index: number;
  archetype: PackagingArchetype;
  lengthIn: number;
  widthIn: number;
  heightIn: number;
  contentWeightLb: number;
  tareLb: number;
  totalWeightLb: number;
  /** NMFC class string (FedEx `freightClass`). */
  freightClass: NmfcClass;
  pcf: number;
  cubicFeet: number;
  skus: string[];
  /** Crated length ≥ 96" (FedEx FXF 100 Item 530 Extreme Length tier). */
  oversized?: boolean;
  sub2PcfWarning?: boolean;
};

export type PackagingWarning = {
  code: "PARENT_SHELL_SKU_STRIPPED" | "LIGHT_PROFILE_SANITIZED" | "SUB_2_PCF";
  sku: string;
  message: string;
};

export type PackagingResult = {
  handlingUnits: HandlingUnit[];
  parcelItemCount: number;
  usedFallbackDims: boolean;
  warnings: PackagingWarning[];
};

function round1(n: number): number {
  return Math.round((n + Number.EPSILON) * 10) / 10;
}

function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

function safeNum(n: number): number {
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/** Woo variable-product shell (`ANCHOR-PARENT`) — never a physical unit. */
export function isParentShellSku(sku: string): boolean {
  return /-PARENT$/i.test(String(sku ?? "").trim());
}

/**
 * Cart lines: Woo returns the parent SKU for a variation without its own SKU,
 * so a `-PARENT` line is still a physical unit — rate it as its bare anchor.
 */
export function normalizeParentShellSku(sku: string): {
  sku: string;
  warning: PackagingWarning | null;
} {
  const raw = String(sku ?? "").trim();
  if (!isParentShellSku(raw)) return { sku: raw, warning: null };
  const bare = raw.replace(/-PARENT$/i, "");
  return {
    sku: bare,
    warning: {
      code: "PARENT_SHELL_SKU_STRIPPED",
      sku: raw,
      message: `${raw} is a Woo variable-product shell (-PARENT); rated as ${bare.toUpperCase()}.`,
    },
  };
}

/**
 * Catalog rows: reject `-PARENT` shell SKUs with a structured warning per
 * row (parents carry no freight profile of their own).
 */
export function stripParentShellSkus<T extends { sku: string }>(
  rows: readonly T[],
): { kept: T[]; warnings: PackagingWarning[] } {
  const kept: T[] = [];
  const warnings: PackagingWarning[] = [];
  for (const row of rows) {
    if (isParentShellSku(row.sku)) {
      warnings.push({
        code: "PARENT_SHELL_SKU_STRIPPED",
        sku: row.sku,
        message: `${row.sku} is a Woo variable-product shell (-PARENT); freight is rated on its purchased variation only.`,
      });
      continue;
    }
    kept.push(row);
  }
  return { kept, warnings };
}

const PARCEL_SKU_RE =
  /^ADD-|COVER|PILLOW|WEIGHT|RTL-CVR|RTL-PIL|FIN-SQB-MIS|FIN-LMB-MIS|ADDIRONWOOD|ADD-IRN-ACC|ADD-SLD-TBL|-MIS-(?:12X2[24]|17(?:X17)?|2[13](?:X2[13])?)$/i;
const DEKTON_SIDEARM_SKU_RE = /^(?:FIN-ESY-MIS-DKT-SIDEARM|ADDON-DEKTON-SIDEARM)$/i;
const STONE_TABLE_RE = /-(?:DIN|BAR|CNT|FIR|COF|SID)-TAB-|-TAB-\d|-TBL-|(?:^|-)DKT-/i;
const STACKABLE_SEATING_RE = /-(?:DIN-CHR|DIN-CHA|BAR-STL|CNT-STL|BST|FLY-BST)-/i;
const CLUB_SEATING_RE = /-(?:SWV|CLB)-|-OTT-|MOONCHAIR|-CHA-MOON|-CHA-MIBSTER/i;
const BOXED_3P_RE = /^3P-|-HTR-|HEATER|KINDLE|-UMB(?:-|$)|^ADD-UMB-BAS$|-CAB-MIS-10X10/i;

/** Deterministic archetype from SKU grammar + net dims (Packet 1.1 table). */
export function classifyPackagingArchetype(
  unit: Pick<PackagingInputUnit, "canonicalSku" | "shipMode" | "lengthIn" | "widthIn" | "weightLb">,
): PackagingArchetype {
  const sku = String(unit.canonicalSku ?? "").trim().toUpperCase();
  if (unit.shipMode === "not_shipped") return "NOT_SHIPPED";
  if (DEKTON_SIDEARM_SKU_RE.test(sku)) return "PARCEL_ACCESSORY";
  if (BOXED_3P_RE.test(sku)) return "BOXED_3P_ACCESSORY";
  if (unit.shipMode === "parcel" || PARCEL_SKU_RE.test(sku)) return "PARCEL_ACCESSORY";
  if (STONE_TABLE_RE.test(sku)) return "CRATED_STONE_TABLE";
  if (STACKABLE_SEATING_RE.test(sku)) return "STACKABLE_SEATING";
  const footprintL = Math.max(safeNum(unit.lengthIn), safeNum(unit.widthIn));
  const footprintW = Math.min(safeNum(unit.lengthIn), safeNum(unit.widthIn));
  if (CLUB_SEATING_RE.test(sku) && footprintL <= 38 && footprintW <= 38) {
    return "DEEP_SEATING_CLUB";
  }
  if (footprintL > 0 && footprintL <= 38 && footprintW <= 38 && !/-(?:SOF|SEC|CHS|DYB|BCH|SWG)-/i.test(sku)) {
    return "DEEP_SEATING_CLUB";
  }
  return "OVERSIZED_FRAME_BOOTH";
}

export function commodityForArchetype(
  archetype: PackagingArchetype,
  canonicalSku = "",
): CommodityGroup {
  switch (archetype) {
    case "CRATED_STONE_TABLE":
      return "STONE_TOP_TABLE";
    case "STACKABLE_SEATING":
    case "DEEP_SEATING_CLUB":
    case "OVERSIZED_FRAME_BOOTH":
      return "SU_WELDED_ALUMINUM";
    case "BOXED_3P_ACCESSORY":
      return /-UMB(?:-|$)|UMB-BAS/i.test(canonicalSku) ? "KD_UMBRELLA_BASE" : "KD_HEATER_APPLIANCE";
    case "PARCEL_ACCESSORY":
    case "NOT_SHIPPED":
      return "KD_ACCESSORY_PARCEL";
  }
}

/** Packet 1.2 post-packaging density (PCF) → NMFC class with commodity floor. */
export function resolveNmfcClass(
  grossWeightLbs: number,
  lengthIn: number,
  widthIn: number,
  heightIn: number,
  commodity: CommodityGroup,
): { nmfcClass: NmfcClass; pcf: number; cubicFeet: number; sub2PcfWarning: boolean } {
  const cubicFeet = Math.max(0.5, (safeNum(lengthIn) * safeNum(widthIn) * safeNum(heightIn)) / 1728);
  const pcf = Number((safeNum(grossWeightLbs) / cubicFeet).toFixed(2));
  let rawClass: number;
  if (pcf >= 15.0) rawClass = 70;
  else if (pcf >= 12.0) rawClass = 85;
  else if (pcf >= 10.0) rawClass = 92.5;
  else if (pcf >= 8.0) rawClass = 100;
  else if (pcf >= 6.0) rawClass = 125;
  else if (pcf >= 4.0) rawClass = 175;
  else rawClass = 250;
  const floored = Math.max(rawClass, COMMODITY_MIN_CLASS_FLOOR[commodity]);
  return {
    nmfcClass: String(floored) as NmfcClass,
    pcf,
    cubicFeet: round2(cubicFeet),
    sub2PcfWarning: pcf < 2.0,
  };
}

type NetDims = { lengthIn: number; widthIn: number; heightIn: number };

/** Long side first so Extreme Length tiers see the true crated length. */
function orient(unit: Pick<PackagingInputUnit, "lengthIn" | "widthIn" | "heightIn">): NetDims {
  const a = safeNum(unit.lengthIn);
  const b = safeNum(unit.widthIn);
  return { lengthIn: Math.max(a, b), widthIn: Math.min(a, b), heightIn: safeNum(unit.heightIn) };
}

/** Stone-table crate: +6/+6/+8 (skip when a dining table is already ≥ 37" tall = pre-crated). */
export function crateStoneTable(
  unit: Pick<PackagingInputUnit, "canonicalSku" | "lengthIn" | "widthIn" | "heightIn">,
): { dims: NetDims; tareLb: number } {
  const net = orient(unit);
  const preCrated = /-DIN-TAB-/i.test(unit.canonicalSku) && net.heightIn >= 37;
  const dims = preCrated
    ? net
    : { lengthIn: net.lengthIn + 6, widthIn: net.widthIn + 6, heightIn: net.heightIn + 8 };
  const footprintSqFt = (dims.lengthIn * dims.widthIn) / 144;
  const shellSqFt =
    (2 * (dims.lengthIn * dims.heightIn + dims.widthIn * dims.heightIn) +
      dims.lengthIn * dims.widthIn) /
    144;
  const tareLb = Math.max(45, Math.ceil(1.6 * footprintSqFt + 0.55 * shellSqFt));
  return { dims, tareLb };
}

export function skidOversizedFrame(
  unit: Pick<PackagingInputUnit, "lengthIn" | "widthIn" | "heightIn">,
): { dims: NetDims; tareLb: number } {
  const net = orient(unit);
  const dims = {
    lengthIn: Math.max(48, net.lengthIn + 4),
    widthIn: Math.max(40, net.widthIn + 4),
    heightIn: net.heightIn + 7,
  };
  const footprintSqFt = (dims.lengthIn * dims.widthIn) / 144;
  return { dims, tareLb: Math.max(55, Math.ceil(1.35 * footprintSqFt)) };
}

export function boxThirdPartyAccessory(
  unit: Pick<PackagingInputUnit, "lengthIn" | "widthIn" | "heightIn" | "weightLb">,
): { dims: NetDims; tareLb: number } {
  const net = orient(unit);
  return {
    dims: { lengthIn: net.lengthIn + 2, widthIn: net.widthIn + 2, heightIn: net.heightIn + 2 },
    tareLb: Math.max(6, Math.ceil(0.08 * safeNum(unit.weightLb))),
  };
}

/** Max chairs per vertical stack under the 84" liftgate clearance cap. */
export function maxChairsPerStack(netHeightIn: number): number {
  const byHeight = Math.floor((STACK_MAX_HEIGHT_IN - 6 - safeNum(netHeightIn)) / 7) + 1;
  return Math.max(1, Math.min(STACK_MAX_CHAIRS_PER_STACK, byHeight));
}

export function stackSeatingPallet(
  units: ReadonlyArray<Pick<PackagingInputUnit, "lengthIn" | "widthIn" | "heightIn">>,
): { dims: NetDims; tareLb: number } {
  const n = units.length;
  const net = units.map(orient);
  const maxL = Math.max(...net.map((d) => d.lengthIn));
  const maxW = Math.max(...net.map((d) => d.widthIn));
  const maxH = Math.max(...net.map((d) => d.heightIn));
  const perStack = maxChairsPerStack(maxH);
  if (n <= perStack) {
    return {
      dims: {
        lengthIn: Math.max(48, maxL + 4),
        widthIn: Math.max(48, maxW + 4),
        heightIn: 6 + maxH + 7 * (n - 1),
      },
      tareLb: 50,
    };
  }
  const tallest = Math.ceil(n / 2);
  return {
    dims: {
      lengthIn: Math.max(60, 2 * (maxW + 4)),
      widthIn: Math.max(48, maxL + 4),
      heightIn: 6 + maxH + 7 * (tallest - 1),
    },
    tareLb: 62,
  };
}

export function skidDeepSeating(
  units: ReadonlyArray<Pick<PackagingInputUnit, "lengthIn" | "widthIn" | "heightIn">>,
): { dims: NetDims; tareLb: number } {
  const maxH = Math.max(...units.map((u) => safeNum(u.heightIn)));
  if (units.length >= 2) {
    return { dims: { lengthIn: 76, widthIn: 48, heightIn: maxH + 7 }, tareLb: 68 };
  }
  return { dims: { lengthIn: 48, widthIn: 48, heightIn: maxH + 7 }, tareLb: 50 };
}

/** `<= 5 lb` / `0 lb` ship-profile sanitizer for co-loaded add-ons (never 0 lb, never ∞ PCF). */
export function sanitizeCoLoadWeightLb(weightLb: number): number {
  return Math.max(safeNum(weightLb), LIGHT_ADDON_MIN_COLOAD_LB);
}

/** Arm count from Hub SKU grammar: armless 0, `-LS`/`-RS` 1, else 2 (seating only). */
export function seatingArmCount(sku: string): number {
  const s = String(sku ?? "").toUpperCase();
  if (/ARMLESS|NOARM|-ARM-|-OTT-|-TAB-|-BST-|-DIN-CHA-19X23/.test(s)) return 0;
  if (/-(?:LS|RS|LAF|RAF)(?:-|$)/.test(s)) return 1;
  return 2;
}

type Draft = {
  archetype: PackagingArchetype;
  commodity: CommodityGroup;
  dims: NetDims;
  contentWeightLb: number;
  tareLb: number;
  skus: string[];
  /** Seating units may receive co-loaded parcels / boxed accessories. */
  acceptsCoLoad: boolean;
};

function finalize(drafts: Draft[]): HandlingUnit[] {
  return drafts.map((d, i) => {
    const lengthIn = Math.ceil(d.dims.lengthIn);
    const widthIn = Math.ceil(d.dims.widthIn);
    const heightIn = Math.ceil(d.dims.heightIn);
    const totalWeightLb = round1(d.contentWeightLb + d.tareLb);
    const nmfc = resolveNmfcClass(totalWeightLb, lengthIn, widthIn, heightIn, d.commodity);
    return {
      index: i + 1,
      archetype: d.archetype,
      lengthIn,
      widthIn,
      heightIn,
      contentWeightLb: round1(d.contentWeightLb),
      tareLb: d.tareLb,
      totalWeightLb,
      freightClass: nmfc.nmfcClass,
      pcf: nmfc.pcf,
      cubicFeet: nmfc.cubicFeet,
      skus: d.skus,
      ...(Math.max(lengthIn, widthIn) >= 96 ? { oversized: true } : {}),
      ...(nmfc.sub2PcfWarning ? { sub2PcfWarning: true } : {}),
    };
  });
}

/**
 * Pack one cart (qty already exploded to 1 per unit) into Packet 1.1 handling units.
 * Never emits a 0 lb / 0 cube unit; accessory-only carts collapse to one carton.
 */
export function packHandlingUnits(
  inputUnits: readonly PackagingInputUnit[],
  mode: ShipProfileBasisMode = shipProfileBasisMode(),
): PackagingResult {
  // Phase 0d: classify + pad on NET dims only (a crated 36" chair is 40" and would mis-class).
  const units = inputUnits.map((u) => toNetPackagingUnit(u, mode));
  const warnings: PackagingWarning[] = [];
  const usedFallbackDims = units.some((u) => u.usedFallbackDims === true && u.shipMode !== "not_shipped");
  const drafts: Draft[] = [];

  const byArchetype = new Map<PackagingArchetype, PackagingInputUnit[]>();
  const sidearms: PackagingInputUnit[] = [];
  for (const u of units) {
    if (isParentShellSku(u.canonicalSku)) {
      warnings.push({
        code: "PARENT_SHELL_SKU_STRIPPED",
        sku: u.sku,
        message: `${u.sku} is a Woo variable-product shell (-PARENT); excluded from freight.`,
      });
      continue;
    }
    if (DEKTON_SIDEARM_SKU_RE.test(u.canonicalSku)) {
      sidearms.push(u);
      continue;
    }
    const archetype = classifyPackagingArchetype(u);
    const list = byArchetype.get(archetype) ?? [];
    list.push(u);
    byArchetype.set(archetype, list);
  }

  for (const u of byArchetype.get("CRATED_STONE_TABLE") ?? []) {
    const crate = crateStoneTable(u);
    drafts.push({
      archetype: "CRATED_STONE_TABLE",
      commodity: "STONE_TOP_TABLE",
      dims: crate.dims,
      contentWeightLb: safeNum(u.weightLb),
      tareLb: crate.tareLb,
      skus: [u.canonicalSku],
      acceptsCoLoad: false,
    });
  }

  // Identical welded chairs / stools nest: ≤ 4 per stack, ≤ 8 per 60×48 pallet.
  const stackGroups = new Map<string, PackagingInputUnit[]>();
  for (const u of byArchetype.get("STACKABLE_SEATING") ?? []) {
    const list = stackGroups.get(u.canonicalSku) ?? [];
    list.push(u);
    stackGroups.set(u.canonicalSku, list);
  }
  for (const group of stackGroups.values()) {
    const perStack = maxChairsPerStack(Math.max(...group.map((g) => safeNum(g.heightIn))));
    const perPallet = Math.min(STACK_MAX_CHAIRS_PER_PALLET, perStack * 2);
    for (let i = 0; i < group.length; i += perPallet) {
      const chunk = group.slice(i, i + perPallet);
      const pallet = stackSeatingPallet(chunk);
      drafts.push({
        archetype: "STACKABLE_SEATING",
        commodity: "SU_WELDED_ALUMINUM",
        dims: pallet.dims,
        contentWeightLb: chunk.reduce((s, c) => s + safeNum(c.weightLb), 0),
        tareLb: pallet.tareLb,
        skus: chunk.map((c) => c.canonicalSku),
        acceptsCoLoad: true,
      });
    }
  }

  // Cushioned / swivel frames never stack: ≤ 2 side-by-side per 76×48 skid.
  const clubs = byArchetype.get("DEEP_SEATING_CLUB") ?? [];
  for (let i = 0; i < clubs.length; i += 2) {
    const pair = clubs.slice(i, i + 2);
    const skid = skidDeepSeating(pair);
    drafts.push({
      archetype: "DEEP_SEATING_CLUB",
      commodity: "SU_WELDED_ALUMINUM",
      dims: skid.dims,
      contentWeightLb: pair.reduce((s, c) => s + safeNum(c.weightLb), 0),
      tareLb: skid.tareLb,
      skus: pair.map((c) => c.canonicalSku),
      acceptsCoLoad: true,
    });
  }

  for (const u of byArchetype.get("OVERSIZED_FRAME_BOOTH") ?? []) {
    const skid = skidOversizedFrame(u);
    drafts.push({
      archetype: "OVERSIZED_FRAME_BOOTH",
      commodity: "SU_WELDED_ALUMINUM",
      dims: skid.dims,
      contentWeightLb: safeNum(u.weightLb),
      tareLb: skid.tareLb,
      skus: [u.canonicalSku],
      acceptsCoLoad: true,
    });
  }

  // +9 lb per arm on the seating unit each Dekton sidearm add-on rides with.
  const armHosts = drafts.filter((d) => d.acceptsCoLoad && d.skus.some((s) => seatingArmCount(s) > 0));
  sidearms.forEach((arm, i) => {
    const host = armHosts[i % Math.max(1, armHosts.length)];
    if (host) {
      const arms = Math.max(1, ...host.skus.map(seatingArmCount));
      host.contentWeightLb += DEKTON_SIDEARM_LB_PER_ARM * arms;
      host.skus.push(arm.canonicalSku);
    } else {
      const list = byArchetype.get("PARCEL_ACCESSORY") ?? [];
      list.push(arm);
      byArchetype.set("PARCEL_ACCESSORY", list);
    }
  });

  const seatingHosts = () =>
    drafts.filter((d) => d.acceptsCoLoad && d.archetype !== "BOXED_3P_ACCESSORY");

  for (const u of byArchetype.get("BOXED_3P_ACCESSORY") ?? []) {
    const box = boxThirdPartyAccessory(u);
    const grossLb = safeNum(u.weightLb) + box.tareLb;
    const host =
      box.dims.lengthIn <= 60 ? seatingHosts().find((d) => d.dims.heightIn <= 72) : undefined;
    if (host) {
      host.contentWeightLb += grossLb;
      host.skus.push(u.canonicalSku);
      continue;
    }
    drafts.push({
      archetype: "BOXED_3P_ACCESSORY",
      commodity: commodityForArchetype("BOXED_3P_ACCESSORY", u.canonicalSku),
      dims: box.dims,
      contentWeightLb: safeNum(u.weightLb),
      tareLb: box.tareLb,
      skus: [u.canonicalSku],
      acceptsCoLoad: false,
    });
  }

  const parcels = byArchetype.get("PARCEL_ACCESSORY") ?? [];
  const virtual = byArchetype.get("NOT_SHIPPED") ?? [];
  for (const p of parcels) {
    if (safeNum(p.weightLb) <= 5) {
      warnings.push({
        code: "LIGHT_PROFILE_SANITIZED",
        sku: p.canonicalSku,
        message: `${p.canonicalSku} ship profile ≤ 5 lb — co-load weight floored at ${LIGHT_ADDON_MIN_COLOAD_LB} lb / standalone carton floored at ${STANDALONE_ACCESSORY_MIN_LB} lb.`,
      });
    }
  }
  if (drafts.length > 0) {
    const host = seatingHosts()[0] ?? drafts[0]!;
    for (const p of parcels) {
      host.contentWeightLb += sanitizeCoLoadWeightLb(p.weightLb);
      host.skus.push(p.canonicalSku);
    }
    host.skus.push(...virtual.map((v) => v.canonicalSku));
  } else if (parcels.length > 0) {
    const maxL = Math.max(...parcels.map((p) => orient(p).lengthIn));
    const maxW = Math.max(...parcels.map((p) => orient(p).widthIn));
    const sumH = parcels.reduce((s, p) => s + orient(p).heightIn, 0);
    const content = parcels.reduce((s, p) => s + sanitizeCoLoadWeightLb(p.weightLb), 0);
    drafts.push({
      archetype: "PARCEL_ACCESSORY",
      commodity: "KD_ACCESSORY_PARCEL",
      dims: {
        lengthIn: Math.max(STANDALONE_ACCESSORY_DIMS_IN.lengthIn, maxL),
        widthIn: Math.max(STANDALONE_ACCESSORY_DIMS_IN.widthIn, maxW),
        heightIn: Math.max(STANDALONE_ACCESSORY_DIMS_IN.heightIn, sumH),
      },
      contentWeightLb: Math.max(STANDALONE_ACCESSORY_MIN_LB, content),
      tareLb: 0,
      skus: [...parcels.map((p) => p.canonicalSku), ...virtual.map((v) => v.canonicalSku)],
      acceptsCoLoad: false,
    });
  }

  const handlingUnits = finalize(drafts);
  for (const hu of handlingUnits) {
    if (hu.sub2PcfWarning) {
      warnings.push({
        code: "SUB_2_PCF",
        sku: hu.skus[0] ?? "",
        message: `Handling unit ${hu.index} density ${hu.pcf} pcf < 2.0 — verify carrier FAK-250 ceiling.`,
      });
    }
  }
  return { handlingUnits, parcelItemCount: parcels.length, usedFallbackDims, warnings };
}

/**
 * Per-profile NMFC class for `catalog_ship_profiles.ltl_class` backfill:
 * one unit packaged as it ships alone (parcel profiles keep their own carton).
 */
export function resolveProfileLtlClass(profile: {
  globalSku: string;
  lengthIn: number | null;
  widthIn: number | null;
  heightIn: number | null;
  weightLb: number | null;
  shipMode: string | null;
  /** Phase 0d: true → crated dims + derived gross weight (rebased to net before packaging). */
  freightAutoDerived?: boolean | null;
  dimsBasis?: ShipProfileDimsBasis | null;
}, mode: ShipProfileBasisMode = shipProfileBasisMode()): {
  ltlClass: NmfcClass;
  archetype: PackagingArchetype;
  pcf: number;
  grossWeightLb: number;
  packagedDims: NetDims;
} {
  const shipModeRaw = String(profile.shipMode ?? "").toLowerCase();
  const shipMode: PackagingInputUnit["shipMode"] =
    shipModeRaw === "parcel" || shipModeRaw === "not_shipped" || shipModeRaw === "white_glove_only"
      ? (shipModeRaw as PackagingInputUnit["shipMode"])
      : "ltl";
  const unit: PackagingInputUnit = toNetPackagingUnit(
    {
      sku: profile.globalSku,
      canonicalSku: profile.globalSku.trim().toUpperCase(),
      lengthIn: safeNum(Number(profile.lengthIn)),
      widthIn: safeNum(Number(profile.widthIn)),
      heightIn: safeNum(Number(profile.heightIn)),
      weightLb: safeNum(Number(profile.weightLb)),
      shipMode,
      dimsBasis: profile.dimsBasis === "crated" || profile.freightAutoDerived === true ? "crated" : "net",
      weightBasis: profile.freightAutoDerived === true ? "derived_gross" : "net",
    },
    mode,
  );
  const archetype = classifyPackagingArchetype(unit);
  if (archetype === "NOT_SHIPPED") {
    const floor = String(COMMODITY_MIN_CLASS_FLOOR.KD_ACCESSORY_PARCEL) as NmfcClass;
    return {
      ltlClass: floor,
      archetype,
      pcf: 0,
      grossWeightLb: 0,
      packagedDims: { lengthIn: 0, widthIn: 0, heightIn: 0 },
    };
  }
  if (archetype === "PARCEL_ACCESSORY") {
    const net = orient(unit);
    const dims =
      net.lengthIn > 0 && net.widthIn > 0 && net.heightIn > 0 ? net : { ...STANDALONE_ACCESSORY_DIMS_IN };
    const gross = sanitizeCoLoadWeightLb(unit.weightLb);
    const nmfc = resolveNmfcClass(gross, dims.lengthIn, dims.widthIn, dims.heightIn, "KD_ACCESSORY_PARCEL");
    return { ltlClass: nmfc.nmfcClass, archetype, pcf: nmfc.pcf, grossWeightLb: gross, packagedDims: dims };
  }
  const [hu] = packHandlingUnits([unit], mode).handlingUnits;
  return {
    ltlClass: hu!.freightClass,
    archetype,
    pcf: hu!.pcf,
    grossWeightLb: hu!.totalWeightLb,
    packagedDims: { lengthIn: hu!.lengthIn, widthIn: hu!.widthIn, heightIn: hu!.heightIn },
  };
}

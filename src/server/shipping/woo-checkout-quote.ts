/**
 * WooCommerce checkout LTL quote engine for POST /api/shipping/quote.
 *
 * Resolves Hub catalog dims → consolidates into 90×40×45 pallets → rates FedEx
 * LTL (Residential + Liftgate) with a hard 4500ms timeout and a deterministic
 * zone/pallet fallback so checkout is never blocked.
 */
import { createHash, createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { and, eq, gt, inArray, isNull, or } from "drizzle-orm";
import {
  FedExFreightError,
  describeFedExFreightFailure,
  getFedExFreightQuote,
  isFedExFreightConfigured,
  resolveFedExFreightEnvironment,
  resolveFedExPostalPlace,
  resolveFedExPostalPlaceSync,
  type FedExDeps,
} from "@/lib/freight/fedex-freight";
import { timingSafeEqualString } from "@/lib/embed-auth";
import { logError } from "@/lib/log/structured";
import { authenticatePrimeviewHandoffToken } from "@/lib/primeview-handoff-auth";
import { authorizeEmbedRequest } from "@/server/showroom/embed-route-auth";
import { getDb } from "@/server/db/client";
import {
  resolveShipProfileDimsBasis,
  type ShipProfileDimsBasis,
} from "@/server/ecommerce/build-dims";
import {
  catalog_ship_profiles,
  ecommerce_listings,
  finished_goods_catalog,
  freight_rate_cache,
  sku_aliases,
} from "@/server/db/schema";
import {
  expandCartItemsForSectionalBundles,
  readSectionalBundleFromListingMeta,
  type SectionalBundleConfig,
} from "@/server/ecommerce/sectional-bundle-pure";
import {
  carrierUnserviceableHold,
  routeFreightZone,
  withCcQuoteReference,
  type ShippingHoldCode,
  type ZoneDecision,
  type ZoneHoldDecision,
} from "@/server/shipping/zone-router";
import {
  normalizeParentShellSku,
  packHandlingUnits,
  type PackagingWarning,
} from "@/server/shipping/packaging-solver";

/** Phoenix factory ship-from (TaxJar + FedEx LTL origin). Override via env. */
export const CCPATIO_FREIGHT_ORIGIN_ZIP = "85043";

export const LTL_PALLET_MAX_LENGTH_IN = 90;
export const LTL_PALLET_MAX_WIDTH_IN = 40;
export const LTL_PALLET_MAX_HEIGHT_IN = 45;
/** Wooden pallet + crating tare per LTL skid. */
export const LTL_PALLET_TARE_LB = 45;
/**
 * Safe handling / LTL content weight cap per skid (excludes pallet tare).
 * Carts that would exceed this open a new package instead of stacking heavier.
 */
export const LTL_PALLET_MAX_CONTENT_WEIGHT_LB = 2000;

export const FEDEX_QUOTE_TIMEOUT_MS = 4500;
export const QUOTE_TTL_MS = 15 * 60 * 1000;

export const RATE_ID_FEDEX_LTL = "ccpatio_fedex_ltl_curbside";
export const RATE_ID_NOT_SHIPPED_INCLUDED = "ccpatio_not_shipped_included";
/** $0 factory dock will-call at Phoenix 85043 (always offered at checkout). */
export const RATE_ID_WILLCALL_FACTORY_PHOENIX = "ccpatio_willcall_factory_phoenix";
/**
 * Retired from Woo checkout (v1.6.0+). Kept for ASC606 / historical order detection only.
 * Do not re-offer at storefront without an explicit product decision + plugin ZIP redeploy.
 */
export const RATE_ID_PICKUP_SCOTTSDALE = "ccpatio_pickup_scottsdale";
/** Retired from Woo checkout (v1.6.0+). Kept for ASC606 / historical order detection only. */
export const RATE_ID_PICKUP_SOLANA = "ccpatio_pickup_solana";

export const RATE_LABEL_FEDEX_LTL =
  "FedEx LTL Curbside Freight (Residential and Liftgate Included)";
/**
 * Zone 3 deterministic fallback (FedEx 5xx / 429 / timeout / unconfigured):
 * distinct customer-facing label so an estimate is never presented as a live
 * carrier rate (Look-Ahead 1.3 / CA Reg 1628 markup exposure).
 */
export const RATE_LABEL_LTL_ESTIMATED =
  "FedEx LTL Curbside Freight, Residential and Liftgate Included (Estimated Rate, Subject to Carrier Verification)";
/** Zone 1 Metro Phoenix White Glove (pre-coupon subtotal tiers). */
export const RATE_ID_WHITE_GLOVE_PHX_METRO = "ccpatio_white_glove_phx_metro";
/** Zone 2 / Zone 2-AZ regional White Glove ($3.00 per one-way mile from 85040). */
export const RATE_ID_WHITE_GLOVE_REGIONAL = "ccpatio_white_glove_regional";
export const RATE_LABEL_WHITE_GLOVE_PHX_METRO =
  "CC Patio White Glove Delivery and Placement (Phoenix Metro)";
export const RATE_LABEL_WHITE_GLOVE_REGIONAL = "CC Patio White Glove Delivery and Placement";
/** Zone 3 FedEx LTL shipment-level accessorials (Packet 1.3). */
export const FEDEX_LTL_SPECIAL_SERVICES = [
  "RESIDENTIAL_DELIVERY",
  "LIFTGATE_DELIVERY",
  "CALL_BEFORE_DELIVERY",
] as const;
/** Packet 1.3 deterministic fallback surcharges (Zone 3 only). */
export const FALLBACK_RESIDENTIAL_DELIVERY_USD = 165;
export const FALLBACK_LIFTGATE_DELIVERY_USD = 135;
export const FALLBACK_EXTREME_LENGTH_96_USD = 260;
export const FALLBACK_EXTREME_LENGTH_120_USD = 495;
export const FALLBACK_CUBIC_CAPACITY_FLOOR_USD = 1950;
export const FALLBACK_CUBIC_CAPACITY_MIN_CUFT = 750;
export const FALLBACK_CUBIC_CAPACITY_MAX_PCF = 6;
export const RATE_LABEL_NOT_SHIPPED_INCLUDED =
  "Included with Custom Furniture Order (No Additional Freight)";
/**
 * Deprecated customer-facing suffix retained as a named export for legacy
 * callers; customer-facing rate labels never append internal diagnostics.
 */
export const RATE_LABEL_FEDEX_LTL_UNVERIFIED_SUFFIX =
  " — ESTIMATE (unverified dims / fallback)";
export const RATE_LABEL_WILLCALL_FACTORY_PHOENIX =
  "Will Call — Factory Phoenix, Arizona (85043)";
/** Historical label only — not returned by buildPickupRates after v1.6.0. */
export const RATE_LABEL_PICKUP_SCOTTSDALE =
  "Showroom Pickup — Scottsdale, AZ (15037 N Scottsdale Rd)";
/** Historical label only — not returned by buildPickupRates after v1.6.0. */
export const RATE_LABEL_PICKUP_SOLANA =
  "Showroom Pickup — Solana Beach, CA (312 S. Cedros Ave)";

/** Safe category fallbacks when a SKU lacks freight dims (e.g. Kindle/Tropics). */
export const FALLBACK_DIMS_BY_CATEGORY: Readonly<
  Record<string, { lengthIn: number; widthIn: number; heightIn: number; weightLb: number }>
> = {
  seating: { lengthIn: 84, widthIn: 36, heightIn: 32, weightLb: 120 },
  table: { lengthIn: 72, widthIn: 40, heightIn: 18, weightLb: 95 },
  lounger: { lengthIn: 80, widthIn: 30, heightIn: 20, weightLb: 85 },
  heater: { lengthIn: 24, widthIn: 24, heightIn: 48, weightLb: 55 },
  lamp: { lengthIn: 18, widthIn: 18, heightIn: 36, weightLb: 25 },
  umbrella: { lengthIn: 88, widthIn: 12, heightIn: 12, weightLb: 35 },
  parcel: { lengthIn: 18, widthIn: 14, heightIn: 8, weightLb: 8 },
  not_shipped: { lengthIn: 0, widthIn: 0, heightIn: 0, weightLb: 0 },
  default: { lengthIn: 60, widthIn: 36, heightIn: 30, weightLb: 90 },
};

/**
 * Deterministic built-in ship profiles for the 6 Mia Storefront Add-Ons and
 * closed-box umbrella cartons so missing/zero DB rows NEVER fall back to
 * phantom 60"×36"×30" 90 lb crates.
 */
export const BUILTIN_SHIP_PROFILES: Readonly<Record<string, CatalogDimRow>> = {
  "ADD-QDR-COR": {
    globalSku: "ADD-QDR-COR",
    lengthIn: 0,
    widthIn: 0,
    heightIn: 0,
    weightLb: 0,
    shipMode: "not_shipped",
    ltlClass: null,
  },
  "ADD-PRO-COV": {
    globalSku: "ADD-PRO-COV",
    lengthIn: 18,
    widthIn: 14,
    heightIn: 6,
    weightLb: 8,
    shipMode: "parcel",
    ltlClass: "100",
  },
  "FIN-SQB-MIS-17X17": {
    globalSku: "FIN-SQB-MIS-17X17",
    lengthIn: 17,
    widthIn: 17,
    heightIn: 6,
    weightLb: 4,
    shipMode: "parcel",
    ltlClass: "100",
  },
  /** Legacy alias — same parcel dims as 17×17 replacement. */
  "FIN-SQB-MIS-21X21": {
    globalSku: "FIN-SQB-MIS-21X21",
    lengthIn: 17,
    widthIn: 17,
    heightIn: 6,
    weightLb: 4,
    shipMode: "parcel",
    ltlClass: "100",
  },
  "FIN-SQB-MIS-23X23": {
    globalSku: "FIN-SQB-MIS-23X23",
    lengthIn: 23,
    widthIn: 23,
    heightIn: 7,
    weightLb: 5,
    shipMode: "parcel",
    ltlClass: "100",
  },
  "FIN-LMB-MIS-12X22": {
    globalSku: "FIN-LMB-MIS-12X22",
    lengthIn: 22,
    widthIn: 12,
    heightIn: 6,
    weightLb: 4,
    shipMode: "parcel",
    ltlClass: "100",
  },
  "FIN-LMB-MIS-12X24": {
    globalSku: "FIN-LMB-MIS-12X24",
    lengthIn: 24,
    widthIn: 12,
    heightIn: 6,
    weightLb: 5,
    shipMode: "parcel",
    ltlClass: "100",
  },
  /** Bravada Ottoman 22×30 — realistic freight (not seating 120 / inflated heuristic 70). */
  "FIN-BRV-OTT-22X30": {
    globalSku: "FIN-BRV-OTT-22X30",
    lengthIn: 34,
    widthIn: 26,
    heightIn: 20,
    weightLb: 40,
    shipMode: "ltl",
    ltlClass: "150",
  },
  "FIN-BRV-OTT-30X22": {
    globalSku: "FIN-BRV-OTT-30X22",
    lengthIn: 34,
    widthIn: 26,
    heightIn: 20,
    weightLb: 40,
    shipMode: "ltl",
    ltlClass: "150",
  },
  "ADD-UMB-BAS": {
    globalSku: "ADD-UMB-BAS",
    lengthIn: 36,
    widthIn: 36,
    heightIn: 10,
    weightLb: 55,
    shipMode: "ltl",
    ltlClass: "85",
  },
  "FIN-MLN-UMB": {
    globalSku: "FIN-MLN-UMB",
    lengthIn: 88,
    widthIn: 12,
    heightIn: 12,
    weightLb: 35,
    shipMode: "ltl",
    ltlClass: "150",
  },
  "FIN-CAN-UMB": {
    globalSku: "FIN-CAN-UMB",
    lengthIn: 90,
    widthIn: 18,
    heightIn: 18,
    weightLb: 95,
    shipMode: "ltl",
    ltlClass: "150",
  },
  /** Ironwood Accents — parcel ride-along (never seating/default LTL fallback). */
  "FIN-ESY-MIS-ADDIRONWOOD": {
    globalSku: "FIN-ESY-MIS-ADDIRONWOOD",
    lengthIn: 12,
    widthIn: 6,
    heightIn: 4,
    weightLb: 3,
    shipMode: "parcel",
    ltlClass: "100",
  },
  "ADD-IRN-ACC": {
    globalSku: "ADD-IRN-ACC",
    lengthIn: 12,
    widthIn: 6,
    heightIn: 4,
    weightLb: 3,
    shipMode: "parcel",
    ltlClass: "100",
  },
  /** Welded Slide Table 12×30 — parcel ride-along (never table 72×40×18 @ 95 lb fallback). */
  "ADD-SLD-TBL": {
    globalSku: "ADD-SLD-TBL",
    lengthIn: 30,
    widthIn: 12,
    heightIn: 6,
    weightLb: 18,
    shipMode: "parcel",
    ltlClass: "100",
  },
  /** Welded Dekton Side Arm 8" — parcel ride-along. */
  "FIN-ESY-MIS-DKT-SIDEARM": {
    globalSku: "FIN-ESY-MIS-DKT-SIDEARM",
    lengthIn: 18,
    widthIn: 8,
    heightIn: 4,
    weightLb: 10,
    shipMode: "parcel",
    ltlClass: "100",
  },
};

export function lookupBuiltinShipProfile(sku: string): CatalogDimRow | null {
  const s = sku.trim().toUpperCase();
  if (BUILTIN_SHIP_PROFILES[s]) return BUILTIN_SHIP_PROFILES[s]!;
  if (s.startsWith("FIN-MLN-UMB")) return { ...BUILTIN_SHIP_PROFILES["FIN-MLN-UMB"]!, globalSku: s };
  if (s.startsWith("FIN-CAN-UMB")) return { ...BUILTIN_SHIP_PROFILES["FIN-CAN-UMB"]!, globalSku: s };
  // Orientation alias for Bravada 22×30 ottoman.
  if (s === "FIN-BRV-OTT-30X22") {
    return { ...BUILTIN_SHIP_PROFILES["FIN-BRV-OTT-22X30"]!, globalSku: s };
  }
  return null;
}

/** Distance bands from AZ for deterministic fallback LTL. */
const STATE_BAND: Readonly<Record<string, 1 | 2 | 3 | 4 | 5>> = {
  AZ: 1,
  NM: 1,
  NV: 1,
  UT: 1,
  CA: 2,
  CO: 2,
  TX: 2,
  OR: 3,
  WA: 3,
  ID: 3,
  MT: 3,
  WY: 3,
  OK: 3,
  KS: 3,
  NE: 3,
  SD: 3,
  ND: 3,
  MO: 4,
  AR: 4,
  LA: 4,
  MS: 4,
  AL: 4,
  TN: 4,
  KY: 4,
  IL: 4,
  IA: 4,
  MN: 4,
  WI: 4,
  MI: 4,
  IN: 4,
  OH: 4,
  GA: 5,
  FL: 5,
  SC: 5,
  NC: 5,
  VA: 5,
  WV: 5,
  PA: 5,
  NY: 5,
  NJ: 5,
  CT: 5,
  MA: 5,
  RI: 5,
  NH: 5,
  VT: 5,
  ME: 5,
  MD: 5,
  DE: 5,
  DC: 5,
  HI: 5,
  AK: 5,
};

const BAND_BASE_USD: Readonly<Record<1 | 2 | 3 | 4 | 5, number>> = {
  1: 285,
  2: 365,
  3: 445,
  4: 525,
  5: 625,
};

export type QuoteDestination = {
  country?: string;
  state?: string;
  postcode: string;
  city?: string;
  address_1?: string;
  address_2?: string;
  residential?: boolean;
};

export type StandardLtlEligibility =
  | { eligible: true }
  | {
      eligible: false;
      reason: "non_us_destination" | "po_box_not_supported" | "non_contiguous_us";
      freightConciergeNotice: string;
      allowPhoenixWillCall: boolean;
    };

const PO_BOX_RE = /\b(?:p\.?\s*o\.?\s*box|post\s+office\s+box|p\.?\s*o\.?\s*b\.?\s*\d+)\b/i;

/**
 * Pure guardrail preventing standard mainland FedEx LTL pricing on destinations
 * that require a concierge quote or a physical street address:
 * - Non-US destinations
 * - PO Box addresses (`address_1` or `address_2`)
 * - Hawaii (`HI`, ZIP `967xx`–`968xx`) and Alaska (`AK`, ZIP `995xx`–`999xx`)
 */
export function classifyStandardLtlEligibility(
  destination: QuoteDestination,
): StandardLtlEligibility {
  const country = (destination.country ?? "US").trim().toUpperCase();
  if (country && country !== "US" && country !== "USA") {
    return {
      eligible: false,
      reason: "non_us_destination",
      freightConciergeNotice:
        "International freight requires a custom quote — please call CC Patio Concierge at (480) 949-4500.",
      allowPhoenixWillCall: false,
    };
  }

  const addr1 = (destination.address_1 ?? "").trim();
  const addr2 = (destination.address_2 ?? "").trim();
  if (PO_BOX_RE.test(addr1) || PO_BOX_RE.test(addr2)) {
    return {
      eligible: false,
      reason: "po_box_not_supported",
      freightConciergeNotice:
        "Curbside freight delivery requires a physical street address (PO Boxes cannot receive LTL freight). Enter a street address or call CC Patio Concierge at (480) 949-4500.",
      allowPhoenixWillCall: true,
    };
  }

  const state = (destination.state ?? "").trim().toUpperCase();
  const zip5 = normalizeDestinationZip(destination.postcode);
  const zipPrefix3 = zip5.length === 5 ? Number(zip5.slice(0, 3)) : NaN;
  const isHawaii = state === "HI" || zipPrefix3 === 967 || zipPrefix3 === 968;
  const isAlaska =
    state === "AK" || (Number.isFinite(zipPrefix3) && zipPrefix3 >= 995 && zipPrefix3 <= 999);
  if (isHawaii || isAlaska) {
    return {
      eligible: false,
      reason: "non_contiguous_us",
      freightConciergeNotice:
        "Hawaii and Alaska deliveries require a custom ocean or air freight quote — please call CC Patio Concierge at (480) 949-4500.",
      allowPhoenixWillCall: true,
    };
  }

  return { eligible: true };
}

export type QuoteCartItem = {
  sku: string;
  quantity: number;
  /** Post-coupon line total (Woo `line_items[].total`). Never a tier basis. */
  line_total?: number;
  /** Pre-coupon line subtotal (Woo `line_items[].subtotal`) — Zone 1 tier basis. */
  line_subtotal?: number;
};

export type QuoteRequestBody = {
  currency?: string;
  destination: QuoteDestination;
  items: QuoteCartItem[];
  /** Optional pre-coupon merchandise subtotal (cart `subtotal` before coupons). */
  preCouponSubtotal?: number;
};

export type ResolvedShipItem = {
  sku: string;
  canonicalSku: string;
  quantity: number;
  lengthIn: number;
  widthIn: number;
  heightIn: number;
  weightLb: number;
  freightClass: string;
  shipMode: "ltl" | "parcel" | "white_glove_only" | "not_shipped";
  /** False when catalog_ship_profiles.stackable is explicitly false. Omitted → stackable. */
  stackable?: boolean;
  usedFallbackDims: boolean;
  volumeIn3: number;
  /** Phase 0d: packaging solver rebases `crated` units to net before padding once. */
  dimsBasis?: ShipProfileDimsBasis;
  weightBasis?: "net" | "derived_gross";
};

export type BuiltPallet = {
  index: number;
  lengthIn: number;
  widthIn: number;
  heightIn: number;
  contentWeightLb: number;
  tareLb: number;
  totalWeightLb: number;
  freightClass: string;
  skus: string[];
  oversized?: boolean;
  /** Packet 1.1 packaging archetype (crate / chair stack / skid / boxed). */
  archetype?: string;
  pcf?: number;
  cubicFeet?: number;
};

export type ShippingRateOption = {
  id: string;
  label: string;
  cost: number;
  taxable: boolean;
  rateSource:
    | "fedex_ltl_live"
    | "fallback_zone_matrix"
    | "white_glove_zone_matrix"
    | "showroom_pickup"
    | "factory_will_call"
    | "not_shipped_included";
  estimatedTransitDays: number | null;
  meta: Record<string, string | number | boolean | null>;
};

/**
 * Operator / checkout guard: never treat fallback or missing-dim LTL as a
 * verified live carrier rate.
 */
export type FreightQuoteIntegrity = {
  dimsVerified: boolean;
  ltlRateVerified: boolean;
  /** True only when catalog dims are complete AND FedEx live rating succeeded. */
  quoteVerified: boolean;
  reasons: string[];
};

export type ShippingQuoteResult = {
  ok: true;
  quoteId: string;
  expiresAt: string;
  originZip: string;
  /** FedEx Freight sandbox vs production path used for this Hub quote (never secrets). */
  fedexEnvironment: "sandbox" | "production";
  destination: {
    country: string;
    state: string;
    postcode: string;
    city: string;
    residential: boolean;
  };
  palletSummary: {
    palletCount: number;
    totalWeightLbs: number;
    pallets: BuiltPallet[];
    usedFallbackDims: boolean;
    parcelItemCount: number;
  };
  rates: ShippingRateOption[];
  /** Non-secret FedEx blocker when LTL used zone-matrix fallback. */
  fallbackReason?: string | null;
  /** Set when standard mainland LTL is intentionally omitted (Zone 4 hard-hold reasons). */
  ltlBlockedReason?:
    | "non_us_destination"
    | "po_box_not_supported"
    | "non_contiguous_us"
    | "military_apo_fpo_dpo"
    | "island_ferry_zip"
    | "oversized_120"
    | "carrier_unserviceable"
    | null;
  /** Plain-English concierge callout shown on checkout when standard LTL is omitted. */
  freightConciergeNotice?: string | null;
  /**
   * Zone 4 hard-hold (Look-Ahead 1.4): always paired with `rates: []` so the
   * plugin renders the Concierge CTA instead of inventing a $0 rate.
   */
  holdCode?: ShippingHoldCode;
  /** Customer-facing hold copy rendered by the plugin's no-shipping filter. */
  customerMessage?: string;
  /** PR #13.1 concierge reference (`#CC-xxxx`) stamped into the Zone-4 hold copy + portal_audit_log. */
  ccReference?: string;
  /** Mia-locked freight zone the destination resolved to (Step 0 → 5). */
  freightZone?: ZoneDecision["zone"];
  /** Structured packaging notes (e.g. `-PARENT` shell stripped, ≤ 5 lb sanitized). */
  packagingWarnings?: PackagingWarning[];
  /** Explicit verified/unverified classification for fallback / missing dims. */
  integrity: FreightQuoteIntegrity;
  /** True when the live FedEx LTL rate was served from the short-TTL quote cache. */
  cacheHit?: boolean;
};

/** Pure classifier — unit-tested; no I/O. */
export function classifyFreightQuoteIntegrity(input: {
  usedFallbackDims: boolean;
  rateSource: ShippingRateOption["rateSource"] | "emergency_fallback";
  forceFallback?: boolean;
  fallbackReason?: string | null;
}): FreightQuoteIntegrity {
  const reasons: string[] = [];
  const dimsVerified = !input.usedFallbackDims;
  if (!dimsVerified) {
    reasons.push("missing_or_fallback_dims");
  }
  if (input.forceFallback) {
    reasons.push("force_fallback");
  }
  const isLive = input.rateSource === "fedex_ltl_live";
  const isFallbackMatrix = input.rateSource === "fallback_zone_matrix";
  const isEmergency = input.rateSource === "emergency_fallback";
  if (isFallbackMatrix) {
    reasons.push("fallback_zone_matrix");
  }
  if (isEmergency) {
    reasons.push("emergency_fallback");
  }
  if (input.fallbackReason?.trim()) {
    reasons.push(`reason:${input.fallbackReason.trim()}`);
  }
  const ltlRateVerified = isLive && dimsVerified && !input.forceFallback;
  const quoteVerified = ltlRateVerified;
  if (!ltlRateVerified && isLive && !dimsVerified) {
    reasons.push("live_rate_on_unverified_dims");
  }
  return {
    dimsVerified,
    ltlRateVerified,
    quoteVerified,
    reasons: [...new Set(reasons)],
  };
}

export type CatalogDimRow = {
  globalSku: string;
  lengthIn: number | null;
  widthIn: number | null;
  heightIn: number | null;
  weightLb: number | null;
  shipMode: string | null;
  ltlClass: string | null;
  /** When false, unit never co-stacks onto another open pallet. Null/undefined → stackable. */
  stackable?: boolean | null;
  productName?: string | null;
  /** Phase 0d: `crated` when the ship profile already carries the +4" crate (build-dims). */
  dimsBasis?: ShipProfileDimsBasis | null;
  /** Phase 0d: true when weight_lb is net + carton tare from `deriveFreightFromBuildDims`. */
  freightAutoDerived?: boolean | null;
};

export type QuoteCatalogDeps = {
  resolveAliases: (skus: string[]) => Promise<Map<string, string>>;
  loadDims: (canonicalSkus: string[]) => Promise<Map<string, CatalogDimRow>>;
  /** Optional loader for Multi-Piece Set / Sectional bundle definitions. */
  loadSectionalBundles?: (
    canonicalSkus: string[],
  ) => Promise<Map<string, SectionalBundleConfig>>;
  /**
   * Pre-coupon unit prices (regular or active sale) when the request omits
   * `line_subtotal` — Zone 1 tier basis. Defaults to Hub listings in production.
   */
  loadUnitPrices?: (canonicalSkus: string[]) => Promise<Map<string, number>>;
  fedex?: FedExDeps;
  now?: () => number;
  originZip?: string;
  /** Force fallback (tests). */
  forceFallback?: boolean;
  /**
   * Admin toggle for Solana Beach $0 pickup. When omitted, Hub loads the
   * persisted shipping pickup policy (default false).
   */
  allowSolanaBeachPickup?: boolean;
  loadAllowSolanaBeachPickup?: () => Promise<boolean>;
  /** Bypass the 15-minute live FedEx LTL quote cache (e.g. `nocache=1`). */
  nocache?: boolean;
  /** Explicitly opt in/out of the quote cache (tests injecting `deps.fedex`). */
  useCache?: boolean;
  /** Optional isolated cache instance (defaults to module-scoped short-TTL cache). */
  cache?: ShippingQuoteCache;
  /** Optional L2 shared Postgres quote cache adapter (defaults to `freight_rate_cache`, fail-open). */
  l2Cache?: ShippingQuoteL2Cache | null;
  /**
   * Records each Zone-4 `#CC-xxxx` concierge hold. Defaults to `portal_audit_log` in production;
   * `null` disables it. A write failure is logged and never turns a hold into a rate.
   */
  recordConciergeHold?: ((entry: ConciergeHoldAuditEntry) => Promise<void>) | null;
};

export type ConciergeHoldAuditEntry = {
  ccReference: string;
  quoteId: string;
  holdCode: ZoneHoldDecision["holdCode"];
  holdReason: ZoneHoldDecision["holdReason"];
  step: ZoneHoldDecision["step"];
  destination: { country: string; state: string; postcode: string };
  preCouponSubtotalUsd: number | null;
  items: Array<{ sku: string; quantity: number }>;
  fallbackReason: string | null;
};

export const CONCIERGE_HOLD_AUDIT_ACTION = "shipping_concierge_hold_quoted" as const;

/** `portal_audit_log` row for a `#CC-xxxx` hold (System actor, not undoable, no customer PII). */
export async function writeConciergeHoldAuditEntry(entry: ConciergeHoldAuditEntry): Promise<void> {
  const { writePortalAuditEntry } = await import("@/server/ecommerce/portal-audit-log");
  await writePortalAuditEntry({
    actor: { email: null, label: "System" },
    actionType: CONCIERGE_HOLD_AUDIT_ACTION,
    entityType: "shipping_quote",
    entityId: entry.quoteId,
    summary: `Concierge hold ${entry.ccReference} (${entry.holdReason}) for ${entry.destination.country} ${entry.destination.postcode || "?"}`,
    afterState: { ...entry },
    undoable: false,
  });
}

function shouldUseDefaultConciergeHoldAudit(deps: QuoteCatalogDeps): boolean {
  if (deps.recordConciergeHold !== undefined) return false;
  if (!process.env.POSTGRES_URL?.trim()) return false;
  if (process.env.VITEST === "true" && process.env.RUN_DB_TESTS !== "1") return false;
  return true;
}

export type ShippingQuoteL2Cache = {
  get: (cacheKey: string, nowMs: number) => Promise<CachedFedExRate | null>;
  set: (cacheKey: string, destZip: string, entry: CachedFedExRate) => Promise<void>;
};

export function buildFreightRateCacheHash(cacheKey: string): string {
  return createHash("sha256").update(`woo-ltl-v1:${cacheKey}`).digest("hex");
}

function shouldUseDefaultPostgresQuoteCache(deps: QuoteCatalogDeps): boolean {
  if (deps.cache !== undefined) return false;
  if (deps.l2Cache === null) return false;
  if (!process.env.POSTGRES_URL?.trim()) return false;
  if (process.env.VITEST === "true" && process.env.RUN_DB_TESTS !== "1") return false;
  return true;
}

const defaultPostgresQuoteL2Cache: ShippingQuoteL2Cache = {
  async get(cacheKey, nowMs) {
    try {
      const db = getDb();
      const inputHash = buildFreightRateCacheHash(cacheKey);
      const [row] = await db
        .select({
          plan: freight_rate_cache.plan,
          expires_at: freight_rate_cache.expires_at,
        })
        .from(freight_rate_cache)
        .where(
          and(
            eq(freight_rate_cache.input_hash, inputHash),
            gt(freight_rate_cache.expires_at, new Date(nowMs)),
          ),
        )
        .limit(1);
      if (!row || !row.plan || typeof row.plan !== "object") return null;
      const plan = row.plan as Record<string, unknown>;
      const cost = Number(plan.cost);
      if (!Number.isFinite(cost) || cost <= 0) return null;
      if (plan.rateSource !== "fedex_ltl_live") return null;
      const expiresAtMs = row.expires_at instanceof Date ? row.expires_at.getTime() : Number(plan.expiresAtMs);
      if (!Number.isFinite(expiresAtMs) || nowMs >= expiresAtMs) return null;
      const daysRaw = plan.estimatedTransitDays;
      const estimatedTransitDays =
        typeof daysRaw === "number" && Number.isFinite(daysRaw) ? daysRaw : null;
      const cachedAtMs =
        typeof plan.cachedAtMs === "number" && Number.isFinite(plan.cachedAtMs)
          ? plan.cachedAtMs
          : nowMs;
      return {
        cost,
        estimatedTransitDays,
        rateSource: "fedex_ltl_live",
        cachedAtMs,
        expiresAtMs,
      };
    } catch {
      // Fail-open: never block checkout if Postgres L2 cache read fails.
      return null;
    }
  },
  async set(cacheKey, destZip, entry) {
    try {
      const db = getDb();
      const inputHash = buildFreightRateCacheHash(cacheKey);
      const zip5 = normalizeDestinationZip(destZip).padEnd(5, "0").slice(0, 5);
      await db
        .insert(freight_rate_cache)
        .values({
          input_hash: inputHash,
          dest_zip: zip5,
          plan: entry,
          error: null,
          expires_at: new Date(entry.expiresAtMs),
        })
        .onConflictDoUpdate({
          target: freight_rate_cache.input_hash,
          set: {
            dest_zip: zip5,
            plan: entry,
            error: null,
            expires_at: new Date(entry.expiresAtMs),
          },
        });
    } catch {
      // Fail-open: never block checkout if Postgres L2 cache write fails.
    }
  },
};

export const QUOTE_CACHE_TTL_MS = QUOTE_TTL_MS;
const QUOTE_CACHE_MAX_ENTRIES = 500;

export type CachedFedExRate = {
  cost: number;
  estimatedTransitDays: number | null;
  rateSource: "fedex_ltl_live";
  cachedAtMs: number;
  expiresAtMs: number;
};

export type ShippingQuoteCache = {
  get: (key: string, nowMs: number) => CachedFedExRate | null;
  set: (key: string, entry: CachedFedExRate) => void;
  clear: () => void;
  size: () => number;
};

export function createShippingQuoteCache(
  maxEntries = QUOTE_CACHE_MAX_ENTRIES,
): ShippingQuoteCache {
  const store = new Map<string, CachedFedExRate>();
  return {
    get(key, nowMs) {
      const hit = store.get(key);
      if (!hit) return null;
      if (nowMs >= hit.expiresAtMs) {
        store.delete(key);
        return null;
      }
      // Refresh LRU position.
      store.delete(key);
      store.set(key, hit);
      return hit;
    },
    set(key, entry) {
      if (store.has(key)) {
        store.delete(key);
      } else if (store.size >= maxEntries) {
        const oldestKey = store.keys().next().value;
        if (oldestKey !== undefined) store.delete(oldestKey);
      }
      store.set(key, entry);
    },
    clear() {
      store.clear();
    },
    size() {
      return store.size;
    },
  };
}

const defaultShippingQuoteCache = createShippingQuoteCache();

export function clearShippingQuoteCache(): void {
  defaultShippingQuoteCache.clear();
}

/**
 * Deterministic pallet signature for short-TTL quote caching.
 * Captures physical rating dimensions, total weight, freight class, and oversized flag.
 */
export function buildPalletSignature(pallets: readonly BuiltPallet[]): string {
  return pallets
    .map(
      (p) =>
        `${p.lengthIn}x${p.widthIn}x${p.heightIn}:${p.totalWeightLb}:${p.freightClass || "175"}:${p.oversized ? "O" : "S"}`,
    )
    .sort()
    .join("|");
}

/**
 * Normalized cache key for 15-minute FedEx LTL quote caching:
 * `originZip + destZip + residential + palletSignature` (scoped by FedEx env).
 */
export function buildShippingQuoteCacheKey(input: {
  originZip: string;
  destZip: string;
  residential: boolean;
  pallets: readonly BuiltPallet[];
  fedexEnvironment?: "sandbox" | "production";
}): string {
  const originZip = normalizeDestinationZip(input.originZip) || input.originZip.trim();
  const destZip = normalizeDestinationZip(input.destZip) || input.destZip.trim();
  const residential = input.residential ? "res" : "com";
  const envTag = input.fedexEnvironment ?? resolveFedExFreightEnvironment();
  const palletSignature = buildPalletSignature(input.pallets);
  return `${envTag}|${originZip}|${destZip}|${residential}|${palletSignature}`;
}

function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

function round1(n: number): number {
  return Math.round((n + Number.EPSILON) * 10) / 10;
}

function parseNum(raw: string | number | null | undefined): number | null {
  if (raw == null) return null;
  if (typeof raw === "number") return Number.isFinite(raw) && raw > 0 ? raw : null;
  const m = String(raw).replace(/,/g, "").match(/\d+(?:\.\d+)?/);
  if (!m) return null;
  const n = Number(m[0]);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function parseNonNegNum(raw: string | number | null | undefined): number | null {
  if (raw == null) return null;
  if (typeof raw === "number") return Number.isFinite(raw) && raw >= 0 ? raw : null;
  const m = String(raw).replace(/,/g, "").match(/\d+(?:\.\d+)?/);
  if (!m) return null;
  const n = Number(m[0]);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

export function normalizeShippingSecret(raw: string | null | undefined): string {
  if (!raw) return "";
  return raw.trim().replace(/^["']+|["']+$/g, "").replace(/[\r\n]+/g, "");
}

/** Purpose tag for deterministic HMAC derivation (never logs material). */
const WOO_SHIPPING_QUOTE_DERIVE_PURPOSE = "ccpatio-woo-shipping-quote-v1";

export type WooShippingQuoteSecretSource =
  | "explicit_env"
  | "derived_fallback"
  | "missing";

export type WooShippingQuoteSecretResolution = {
  /** Shared secret for ZIP bake + `X-CCPatio-Shipping-Secret` verifier. */
  secret: string;
  source: WooShippingQuoteSecretSource;
  /** Server-only Sync & Health note; never includes secret material. */
  readinessWarning: string | null;
};

/**
 * Prefer explicit `WOO_SHIPPING_QUOTE_SECRET`. When unset, derive a deterministic
 * HMAC-SHA256 shipping-quote token from a server-only secret so ZIP downloads and
 * `POST /api/shipping/quote` stay aligned without baking `WOOCOMMERCE_WEBHOOK_SECRET`.
 */
function pickShippingQuoteDerivationMaterial(
  env: NodeJS.Dict<string>,
): string {
  for (const key of [
    "HUB_INTERNAL_API_SECRET",
    "SUPABASE_SERVICE_ROLE_KEY",
    "CRON_SECRET",
  ] as const) {
    const value = normalizeShippingSecret(env[key]);
    if (value) return value;
  }
  return "";
}

function deriveWooShippingQuoteSecret(material: string): string {
  return createHmac("sha256", material)
    .update(WOO_SHIPPING_QUOTE_DERIVE_PURPOSE)
    .digest("hex");
}

/**
 * Canonical resolver for plugin ZIP bake + quote-route auth.
 * Never falls back to `WOOCOMMERCE_WEBHOOK_SECRET`.
 */
export function resolveWooShippingQuoteSecret(
  env: NodeJS.Dict<string> = process.env,
): WooShippingQuoteSecretResolution {
  const explicit = normalizeShippingSecret(env.WOO_SHIPPING_QUOTE_SECRET);
  if (explicit) {
    return {
      secret: explicit,
      source: "explicit_env",
      readinessWarning: null,
    };
  }

  const material = pickShippingQuoteDerivationMaterial(env);
  if (material) {
    return {
      secret: deriveWooShippingQuoteSecret(material),
      source: "derived_fallback",
      readinessWarning:
        "WOO_SHIPPING_QUOTE_SECRET unset — using server-derived shipping-quote token. Set an explicit WOO_SHIPPING_QUOTE_SECRET in Vercel Production (never reuse WOOCOMMERCE_WEBHOOK_SECRET).",
    };
  }

  return {
    secret: "",
    source: "missing",
    readinessWarning:
      "WOO_SHIPPING_QUOTE_SECRET missing and no server derivation material (HUB_INTERNAL_API_SECRET / SUPABASE_SERVICE_ROLE_KEY / CRON_SECRET) — shipping ZIP download and quote auth unavailable.",
  };
}

/** Shared secret string for ZIP bake + POST /api/shipping/quote verifier. */
export function resolveShippingQuoteSecret(
  env: NodeJS.Dict<string> = process.env,
): string {
  return resolveWooShippingQuoteSecret(env).secret;
}

/** Constant-time compare of shipping shared secrets. */
export function shippingSecretMatches(
  provided: string | null | undefined,
  expected: string,
): boolean {
  const a = normalizeShippingSecret(provided);
  const b = normalizeShippingSecret(expected);
  if (!a || !b) return false;
  try {
    const ab = Buffer.from(a, "utf8");
    const bb = Buffer.from(b, "utf8");
    if (ab.length !== bb.length) {
      // Still run a compare to reduce length-leak timing; result discarded.
      timingSafeEqual(ab, Buffer.alloc(ab.length));
      return false;
    }
    return timingSafeEqual(ab, bb);
  } catch {
    return timingSafeEqualString(a, b);
  }
}

export async function authorizeShippingQuoteRequest(
  request: Request,
): Promise<{ ok: true; via: "shipping_secret" | "partner" | "embed" } | { ok: false }> {
  const expected = resolveShippingQuoteSecret();
  const headerSecret =
    request.headers.get("x-ccpatio-shipping-secret") ??
    request.headers.get("X-CCPatio-Shipping-Secret");
  if (expected && shippingSecretMatches(headerSecret, expected)) {
    return { ok: true, via: "shipping_secret" };
  }

  const url = new URL(request.url);
  const partnerToken =
    request.headers.get("x-ccpatio-partner-token") ??
    request.headers.get("X-CCPatio-Partner-Token") ??
    request.headers.get("x-primeview-partner-token") ??
    url.searchParams.get("token");
  const partner = authenticatePrimeviewHandoffToken(partnerToken);
  if (partner.ok) return { ok: true, via: "partner" };

  if (await authorizeEmbedRequest(request)) {
    return { ok: true, via: "embed" };
  }

  return { ok: false };
}

export function normalizeSku(raw: string): string {
  return raw.trim().toUpperCase();
}

/** Strip facing suffix for SOW/dim lookup fallback. */
export function baseSkuWithoutFacing(sku: string): string {
  return normalizeSku(sku).replace(/-(LS|RS)$/i, "");
}

export function inferFallbackCategory(sku: string, productName?: string | null): string {
  const s = normalizeSku(sku);
  const name = (productName ?? "").toLowerCase();
  if (s === "ADD-QDR-COR" || /quick.?dry\s+foam/i.test(name)) {
    return "not_shipped";
  }
  // Ironwood / Slide Table before TABLE|TBL heuristic (ADD-SLD-TBL would otherwise → table).
  if (
    s === "FIN-ESY-MIS-ADDIRONWOOD" ||
    s === "ADD-IRN-ACC" ||
    s === "ADD-SLD-TBL" ||
    /COVER|PILLOW|WEIGHT|CUSHION-ONLY|RTL-CVR|RTL-PIL|ADD-PRO-COV|FIN-SQB-MIS|FIN-LMB-MIS|ADDIRONWOOD|ADD-IRN-ACC|ADD-SLD-TBL/i.test(
      s,
    ) ||
    /cover|pillow|weight|ironwood|slide\s*table/.test(name)
  ) {
    return "parcel";
  }
  if (/HEATER|HEAT/i.test(s) || /heater/.test(name)) return "heater";
  if (/LAMP|LIGHT/i.test(s) || /lamp|lantern/.test(name)) return "lamp";
  if (/UMBRELLA|UMB/i.test(s) || /umbrella/.test(name)) return "umbrella";
  if (/LOUNGE|CHAISE|DAYBED/i.test(s) || /lounger|chaise|daybed/.test(name)) return "lounger";
  if (/TABLE|TBL|COFFEE|DINING|SIDE/i.test(s) || /table/.test(name)) return "table";
  if (/SOFA|CHAIR|SECTIONAL|OTTOMAN|BENCH|STOOL/i.test(s) || /sofa|chair|ottoman|bench/.test(name)) {
    return "seating";
  }
  return "default";
}

export function isParcelLike(item: Pick<ResolvedShipItem, "shipMode" | "weightLb" | "sku">): boolean {
  if (item.shipMode === "not_shipped") return false;
  if (item.shipMode === "parcel") return true;
  if (
    item.weightLb <= 15 &&
    /COVER|PILLOW|WEIGHT|RTL-CVR|RTL-PIL|ADD-PRO-COV|FIN-SQB-MIS|FIN-LMB-MIS|ADDIRONWOOD|ADD-IRN-ACC|ADD-SLD-TBL/i.test(
      item.sku,
    )
  ) {
    return true;
  }
  return false;
}

/** Digits-only ZIP5 (or shorter while the shopper is still typing). */
export function normalizeDestinationZip(postcode: string): string {
  return String(postcode ?? "")
    .replace(/\D/g, "")
    .slice(0, 5);
}

export function isCompleteUsZip5(zip: string): boolean {
  return /^\d{5}$/.test(zip);
}

/** Blank / whitespace-only strings become undefined (Woo often sends ""). */
function optionalPlaceField(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

export function parseQuoteRequest(body: unknown):
  | { ok: true; data: QuoteRequestBody }
  | { ok: false; error: string } {
  if (!body || typeof body !== "object") return { ok: false, error: "Body must be a JSON object" };
  const rec = body as Record<string, unknown>;
  const dest = rec.destination;
  if (!dest || typeof dest !== "object") return { ok: false, error: "destination is required" };
  const d = dest as Record<string, unknown>;
  const postcodeRaw = String(d.postcode ?? "").trim();
  if (!postcodeRaw) return { ok: false, error: "destination.postcode is required" };
  // Prefer digits-only ZIP5; keep raw when the shopper is mid-keystroke (1–4 digits).
  const postcode = normalizeDestinationZip(postcodeRaw) || postcodeRaw;
  const itemsRaw = rec.items;
  if (!Array.isArray(itemsRaw) || itemsRaw.length === 0) {
    return { ok: false, error: "items must be a non-empty array" };
  }
  const items: QuoteCartItem[] = [];
  for (const row of itemsRaw) {
    if (!row || typeof row !== "object") return { ok: false, error: "invalid item" };
    const r = row as Record<string, unknown>;
    const sku = String(r.sku ?? "").trim();
    const quantity = Number(r.quantity);
    if (!sku) return { ok: false, error: "each item requires sku" };
    if (!Number.isFinite(quantity) || quantity <= 0) {
      return { ok: false, error: `invalid quantity for ${sku}` };
    }
    const lineSubtotal = r.line_subtotal != null ? Number(r.line_subtotal) : NaN;
    items.push({
      sku,
      quantity,
      line_total: r.line_total != null ? Number(r.line_total) : undefined,
      ...(Number.isFinite(lineSubtotal) && lineSubtotal >= 0 ? { line_subtotal: lineSubtotal } : {}),
    });
  }
  const preCouponRaw = rec.preCouponSubtotal != null ? Number(rec.preCouponSubtotal) : NaN;
  return {
    ok: true,
    data: {
      ...(Number.isFinite(preCouponRaw) && preCouponRaw >= 0
        ? { preCouponSubtotal: preCouponRaw }
        : {}),
      currency: typeof rec.currency === "string" ? rec.currency : "USD",
      destination: {
        country: typeof d.country === "string" ? d.country : "US",
        state: optionalPlaceField(d.state),
        postcode,
        city: optionalPlaceField(d.city),
        address_1: optionalPlaceField(d.address_1),
        address_2: optionalPlaceField(d.address_2),
        residential: d.residential === false ? false : true,
      },
      items,
    },
  };
}

export async function defaultResolveAliases(skus: string[]): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  for (const s of skus) map.set(s, s);
  if (skus.length === 0) return map;
  try {
    const db = getDb();
    const rows = await db
      .select({
        alias: sku_aliases.alias_sku,
        canonical: sku_aliases.canonical_sku,
      })
      .from(sku_aliases)
      .where(inArray(sku_aliases.alias_sku, skus));
    for (const row of rows) {
      map.set(normalizeSku(row.alias), normalizeSku(row.canonical));
    }
  } catch {
    // Tests / missing DB: identity map is fine; dims loader may still resolve.
  }
  return map;
}

export async function defaultLoadDims(
  canonicalSkus: string[],
): Promise<Map<string, CatalogDimRow>> {
  const out = new Map<string, CatalogDimRow>();
  if (canonicalSkus.length === 0) return out;
  try {
    const db = getDb();
    const shipRows = await db
      .select({
        globalSku: catalog_ship_profiles.global_sku,
        lengthIn: catalog_ship_profiles.length_in,
        widthIn: catalog_ship_profiles.width_in,
        heightIn: catalog_ship_profiles.height_in,
        weightLb: catalog_ship_profiles.weight_lb,
        shipMode: catalog_ship_profiles.ship_mode,
        ltlClass: catalog_ship_profiles.ltl_class,
        stackable: catalog_ship_profiles.stackable,
        freightAutoDerived: catalog_ship_profiles.freight_auto_derived,
        overallWidthIn: finished_goods_catalog.overall_width_in,
        overallDepthIn: finished_goods_catalog.overall_depth_in,
        overallHeightIn: finished_goods_catalog.overall_height_in,
        diameterIn: finished_goods_catalog.diameter_in,
      })
      .from(catalog_ship_profiles)
      .leftJoin(
        finished_goods_catalog,
        eq(finished_goods_catalog.global_sku, catalog_ship_profiles.global_sku),
      )
      .where(inArray(catalog_ship_profiles.global_sku, canonicalSkus));

    for (const row of shipRows) {
      const isNotShipped = String(row.shipMode ?? "").toLowerCase() === "not_shipped";
      const parser = isNotShipped ? parseNonNegNum : parseNum;
      out.set(normalizeSku(row.globalSku), {
        globalSku: normalizeSku(row.globalSku),
        lengthIn: parser(row.lengthIn),
        widthIn: parser(row.widthIn),
        heightIn: parser(row.heightIn),
        weightLb: parser(row.weightLb),
        shipMode: row.shipMode,
        ltlClass: row.ltlClass,
        stackable: row.stackable,
        // Phase 0d: crated (build + 4) profiles are rebased to net inside the packaging solver.
        dimsBasis: resolveShipProfileDimsBasis({
          freightAutoDerived: row.freightAutoDerived,
          shipLengthIn: row.lengthIn,
          shipWidthIn: row.widthIn,
          shipHeightIn: row.heightIn,
          overallWidthIn: row.overallWidthIn,
          overallDepthIn: row.overallDepthIn,
          overallHeightIn: row.overallHeightIn,
          diameterIn: row.diameterIn,
          globalSku: row.globalSku,
        }).basis,
        freightAutoDerived: row.freightAutoDerived === true,
      });
    }

    const missing = canonicalSkus.filter((s) => {
      const row = out.get(normalizeSku(s));
      return !row || row.lengthIn == null || row.widthIn == null || row.heightIn == null || row.weightLb == null;
    });

    if (missing.length > 0) {
      const hubRows = await db
        .select({
          globalSku: finished_goods_catalog.global_sku,
          length: finished_goods_catalog.length,
          depth: finished_goods_catalog.depth,
          height: finished_goods_catalog.height,
          weight: finished_goods_catalog.weight,
          description: finished_goods_catalog.description,
        })
        .from(finished_goods_catalog)
        .where(inArray(finished_goods_catalog.global_sku, missing));

      for (const row of hubRows) {
        const key = normalizeSku(row.globalSku);
        const prev = out.get(key);
        out.set(key, {
          globalSku: key,
          lengthIn: prev?.lengthIn ?? parseNum(row.length),
          widthIn: prev?.widthIn ?? parseNum(row.depth),
          heightIn: prev?.heightIn ?? parseNum(row.height),
          weightLb: prev?.weightLb ?? parseNum(row.weight),
          shipMode: prev?.shipMode ?? null,
          ltlClass: prev?.ltlClass ?? null,
          productName: row.description,
          // Phase 0d: the crate basis follows the ship-profile dims it describes, not FGC fills.
          dimsBasis: prev?.lengthIn != null ? prev?.dimsBasis ?? null : null,
          freightAutoDerived: prev?.weightLb != null ? prev?.freightAutoDerived ?? false : false,
        });
      }

      // ecommerce_listings may carry display dims when catalog_ship_profiles is empty
      const stillMissing = missing.filter((s) => {
        const row = out.get(normalizeSku(s));
        return !row || row.lengthIn == null || row.weightLb == null;
      });
      if (stillMissing.length > 0) {
        const listingRows = await db
          .select({
            globalSku: ecommerce_listings.global_sku,
            wooSku: ecommerce_listings.woo_sku,
            productName: ecommerce_listings.product_name,
          })
          .from(ecommerce_listings)
          .where(
            or(
              inArray(ecommerce_listings.global_sku, stillMissing),
              inArray(ecommerce_listings.woo_sku, stillMissing),
            ),
          );
        for (const row of listingRows) {
          const key = normalizeSku(row.globalSku);
          if (!out.has(key)) {
            out.set(key, {
              globalSku: key,
              lengthIn: null,
              widthIn: null,
              heightIn: null,
              weightLb: null,
              shipMode: null,
              ltlClass: null,
              productName: row.productName,
            });
          } else {
            const prev = out.get(key)!;
            out.set(key, { ...prev, productName: prev.productName ?? row.productName });
          }
        }
      }
    }
  } catch {
    // Caller applies category fallbacks.
  }
  return out;
}

export function resolveCartItems(
  items: QuoteCartItem[],
  aliasMap: Map<string, string>,
  dimMap: Map<string, CatalogDimRow>,
): ResolvedShipItem[] {
  const resolved: ResolvedShipItem[] = [];
  for (const item of items) {
    const raw = normalizeSku(item.sku);
    const aliased = normalizeSku(aliasMap.get(raw) ?? aliasMap.get(item.sku) ?? raw);
    const base = baseSkuWithoutFacing(aliased);
    const rawDim =
      dimMap.get(aliased) ??
      dimMap.get(base) ??
      dimMap.get(raw) ??
      null;
    const builtin = lookupBuiltinShipProfile(aliased) ?? lookupBuiltinShipProfile(base) ?? lookupBuiltinShipProfile(raw);
    // Guard closed-box umbrellas against open-canopy dimensions (e.g. 108"×108"×102").
    const rawHasOpenCanopyUmbrellaDims =
      Boolean(builtin) &&
      (aliased.startsWith("FIN-MLN-UMB") || aliased.startsWith("FIN-CAN-UMB")) &&
      rawDim != null &&
      ((rawDim.widthIn ?? 0) > 24 || (rawDim.heightIn ?? 0) > 24);
    const dim = rawHasOpenCanopyUmbrellaDims ? builtin : rawDim ?? builtin;

    const category = inferFallbackCategory(aliased, dim?.productName);
    const fallback = FALLBACK_DIMS_BY_CATEGORY[category] ?? FALLBACK_DIMS_BY_CATEGORY.default!;

    const shipModeRaw = (dim?.shipMode ?? "").toLowerCase();
    let shipMode: ResolvedShipItem["shipMode"] = "ltl";
    if (shipModeRaw === "parcel") shipMode = "parcel";
    else if (shipModeRaw === "white_glove_only") shipMode = "white_glove_only";
    else if (shipModeRaw === "not_shipped") shipMode = "not_shipped";
    else if (category === "not_shipped") shipMode = "not_shipped";
    else if (category === "parcel") shipMode = "parcel";

    const lengthIn = shipMode === "not_shipped" ? 0 : dim?.lengthIn ?? fallback.lengthIn;
    const widthIn = shipMode === "not_shipped" ? 0 : dim?.widthIn ?? fallback.widthIn;
    const heightIn = shipMode === "not_shipped" ? 0 : dim?.heightIn ?? fallback.heightIn;
    const weightLb = shipMode === "not_shipped" ? 0 : dim?.weightLb ?? fallback.weightLb;
    const usedFallbackDims =
      shipMode === "not_shipped"
        ? false
        : dim?.lengthIn == null ||
          dim?.widthIn == null ||
          dim?.heightIn == null ||
          dim?.weightLb == null;

    const freightClass = dim?.ltlClass?.trim() || (shipMode === "parcel" ? "100" : "175");
    // Explicit false from catalog_ship_profiles blocks co-stacking; missing → stackable.
    const stackable = dim?.stackable === false ? false : true;
    // Phase 0d: only real ship-profile dims carry a crate basis (builtins / fallbacks are net).
    const fromProfile = dim != null && dim === rawDim;
    const dimsBasis: ShipProfileDimsBasis =
      fromProfile && dim.dimsBasis === "crated" && dim.lengthIn != null ? "crated" : "net";
    const weightBasis: "net" | "derived_gross" =
      fromProfile && dim.freightAutoDerived === true && dim.weightLb != null ? "derived_gross" : "net";
    const qty = Math.max(1, Math.floor(item.quantity));

    for (let i = 0; i < qty; i += 1) {
      resolved.push({
        sku: raw,
        canonicalSku: aliased,
        quantity: 1,
        lengthIn,
        widthIn,
        heightIn,
        weightLb,
        freightClass,
        shipMode,
        stackable,
        usedFallbackDims,
        volumeIn3: lengthIn * widthIn * heightIn,
        dimsBasis,
        weightBasis,
      });
    }
  }
  return resolved;
}

/**
 * Bin-pack physical LTL units into 90×40×45 pallets.
 * Combine onto one package when volume, stacked height, and content weight fit
 * and both units are stackable; otherwise open a new package.
 * Parcel-like accessories ride along on the last pallet (or a virtual parcel
 * tote) without spawning dedicated full pallets when alone.
 */
export function consolidatePallets(items: ResolvedShipItem[]): {
  pallets: BuiltPallet[];
  parcelItemCount: number;
  usedFallbackDims: boolean;
} {
  const notShipped = items.filter((i) => i.shipMode === "not_shipped");
  const ltl = items.filter((i) => !isParcelLike(i) && i.shipMode !== "not_shipped");
  const parcel = items.filter((i) => isParcelLike(i));
  const usedFallbackDims = items.some((i) => i.usedFallbackDims);

  const maxVol =
    LTL_PALLET_MAX_LENGTH_IN * LTL_PALLET_MAX_WIDTH_IN * LTL_PALLET_MAX_HEIGHT_IN;

  // Sort largest-first for a stable greedy pack.
  const sorted = [...ltl].sort((a, b) => b.volumeIn3 - a.volumeIn3);
  type Open = {
    usedVol: number;
    maxL: number;
    maxW: number;
    stackedH: number;
    contentWeight: number;
    bestClass: number;
    skus: string[];
    oversized: boolean;
    /** False once a non-stackable unit owns the skid (blocks further co-stack). */
    acceptsStack: boolean;
  };
  const opens: Open[] = [];

  for (const unit of sorted) {
    const isOversized =
      unit.lengthIn > LTL_PALLET_MAX_LENGTH_IN ||
      unit.widthIn > LTL_PALLET_MAX_WIDTH_IN ||
      unit.heightIn > LTL_PALLET_MAX_HEIGHT_IN;
    const unitL = unit.lengthIn;
    const unitW = unit.widthIn;
    const unitH = unit.heightIn;
    const vol = unitL * unitW * unitH;
    const unitStackable = unit.stackable !== false;
    let placed = false;
    // Never co-stack oversized crates; never co-stack onto/with non-stackable units;
    // never exceed volume, height, or content weight caps.
    if (!isOversized && unitStackable) {
      for (const open of opens) {
        if (open.oversized || !open.acceptsStack) continue;
        const nextH = open.stackedH + unitH;
        const nextWeight = open.contentWeight + unit.weightLb;
        if (
          open.usedVol + vol <= maxVol &&
          nextH <= LTL_PALLET_MAX_HEIGHT_IN &&
          nextWeight <= LTL_PALLET_MAX_CONTENT_WEIGHT_LB
        ) {
          open.usedVol += vol;
          open.stackedH = nextH;
          open.maxL = Math.max(open.maxL, unitL);
          open.maxW = Math.max(open.maxW, unitW);
          open.contentWeight = nextWeight;
          open.bestClass = Math.max(open.bestClass, Number(unit.freightClass) || 175);
          open.skus.push(unit.canonicalSku);
          placed = true;
          break;
        }
      }
    }
    if (!placed) {
      opens.push({
        usedVol: vol,
        maxL: unitL,
        maxW: unitW,
        stackedH: unitH,
        contentWeight: unit.weightLb,
        bestClass: Number(unit.freightClass) || 175,
        skus: [unit.canonicalSku],
        oversized: isOversized,
        acceptsStack: unitStackable && !isOversized,
      });
    }
  }

  // Parcel accessories + 0 lb foam upgrades ride inside the furniture shipment (0 extra pallets).
  let parcelWeight = 0;
  const parcelSkus: string[] = [];
  for (const p of parcel) {
    parcelWeight += p.weightLb;
    parcelSkus.push(p.canonicalSku);
  }
  const virtualSkus = notShipped.map((n) => n.canonicalSku);

  if (opens.length === 0 && (parcel.length > 0 || sorted.length === 0)) {
    opens.push({
      usedVol: 0,
      maxL: 24,
      maxW: 18,
      stackedH: 12,
      contentWeight: parcelWeight,
      bestClass: 100,
      skus: [...parcelSkus, ...virtualSkus].length ? [...parcelSkus, ...virtualSkus] : ["PARCEL"],
      oversized: false,
      acceptsStack: true,
    });
  } else if (opens.length > 0) {
    const last = opens[opens.length - 1]!;
    if (parcel.length > 0) {
      last.contentWeight += parcelWeight;
      last.skus.push(...parcelSkus);
    }
    if (virtualSkus.length > 0) {
      last.skus.push(...virtualSkus);
    }
  }

  const pallets: BuiltPallet[] = opens.map((o, index) => {
    const isLightToteOnly = o.skus.every(
      (s) =>
        s === "PARCEL" ||
        /COVER|PILLOW|WEIGHT|ADD-PRO-COV|ADD-QDR-COR|FIN-SQB-MIS|FIN-LMB-MIS|ADDIRONWOOD|ADD-IRN-ACC|ADD-SLD-TBL/i.test(
          s,
        ),
    );
    const tare = isLightToteOnly
      ? o.contentWeight > 0
        ? 5
        : 0
      : LTL_PALLET_TARE_LB;
    return {
      index: index + 1,
      lengthIn: o.oversized
        ? Math.round(Math.max(o.maxL, 1))
        : Math.min(Math.max(o.maxL, 1), LTL_PALLET_MAX_LENGTH_IN),
      widthIn: o.oversized
        ? Math.round(Math.max(o.maxW, 1))
        : Math.min(Math.max(o.maxW, 1), LTL_PALLET_MAX_WIDTH_IN),
      heightIn: o.oversized
        ? Math.round(Math.max(o.stackedH, 12))
        : Math.min(Math.max(o.stackedH, 12), LTL_PALLET_MAX_HEIGHT_IN),
      contentWeightLb: round1(o.contentWeight),
      tareLb: tare,
      totalWeightLb: round1(o.contentWeight + tare),
      freightClass: String(o.bestClass),
      skus: o.skus,
      ...(o.oversized ? { oversized: true } : {}),
    };
  });

  return { pallets, parcelItemCount: parcel.length, usedFallbackDims };
}

export function fallbackZoneBand(state: string | undefined): 1 | 2 | 3 | 4 | 5 {
  const st = (state ?? "").trim().toUpperCase();
  return STATE_BAND[st] ?? 4;
}

export function computeFallbackLtlRate(input: {
  state?: string;
  palletCount: number;
  totalWeightLbs: number;
}): { cost: number; estimatedTransitDays: number; band: 1 | 2 | 3 | 4 | 5 } {
  const band = fallbackZoneBand(input.state);
  const base = BAND_BASE_USD[band];
  const palletCount = Math.max(1, input.palletCount);
  const weightFactor = Math.max(0, input.totalWeightLbs - 150) * 0.18;
  const palletFactor = (palletCount - 1) * 145;
  const cost = round2(base + weightFactor + palletFactor);
  const estimatedTransitDays = band <= 2 ? 3 : band <= 3 ? 5 : band <= 4 ? 6 : 8;
  return { cost, estimatedTransitDays, band };
}

/**
 * Packet 1.3 Zone 3 deterministic fallback (FedEx 429 / 5xx / timeout only):
 * zone-matrix base + residential + liftgate + crated extreme-length surcharge,
 * floored at the FXF 100 Item 578 cubic-capacity minimum.
 */
export function computeZone3FallbackLtlRate(input: {
  state?: string;
  pallets: readonly Pick<BuiltPallet, "lengthIn" | "widthIn" | "heightIn" | "totalWeightLb">[];
  residential: boolean;
}): {
  cost: number;
  estimatedTransitDays: number;
  band: 1 | 2 | 3 | 4 | 5;
  accessorialsUsd: number;
  extremeLengthUsd: number;
  cubicCapacityFloorApplied: boolean;
} {
  const totalWeightLbs = input.pallets.reduce((s, p) => s + p.totalWeightLb, 0);
  const base = computeFallbackLtlRate({
    state: input.state,
    palletCount: input.pallets.length,
    totalWeightLbs,
  });
  const accessorialsUsd =
    (input.residential ? FALLBACK_RESIDENTIAL_DELIVERY_USD : 0) + FALLBACK_LIFTGATE_DELIVERY_USD;
  const maxCratedDimIn = input.pallets.reduce(
    (m, p) => Math.max(m, p.lengthIn, p.widthIn),
    0,
  );
  const extremeLengthUsd =
    maxCratedDimIn >= 120
      ? FALLBACK_EXTREME_LENGTH_120_USD
      : maxCratedDimIn >= 96
        ? FALLBACK_EXTREME_LENGTH_96_USD
        : 0;
  const totalCuFt = input.pallets.reduce(
    (s, p) => s + (p.lengthIn * p.widthIn * p.heightIn) / 1728,
    0,
  );
  const avgPcf = totalCuFt > 0 ? totalWeightLbs / totalCuFt : Number.POSITIVE_INFINITY;
  let cost = round2(base.cost + accessorialsUsd + extremeLengthUsd);
  const cubicCapacityFloorApplied =
    totalCuFt >= FALLBACK_CUBIC_CAPACITY_MIN_CUFT &&
    avgPcf < FALLBACK_CUBIC_CAPACITY_MAX_PCF &&
    cost < FALLBACK_CUBIC_CAPACITY_FLOOR_USD;
  if (cubicCapacityFloorApplied) cost = FALLBACK_CUBIC_CAPACITY_FLOOR_USD;
  return {
    cost,
    estimatedTransitDays: base.estimatedTransitDays,
    band: base.band,
    accessorialsUsd,
    extremeLengthUsd,
    cubicCapacityFloorApplied,
  };
}

async function rateFedExOrFallback(input: {
  originZip: string;
  destZip: string;
  city?: string;
  state?: string;
  residential: boolean;
  pallets: BuiltPallet[];
  deps: QuoteCatalogDeps;
}): Promise<{
  cost: number;
  estimatedTransitDays: number | null;
  rateSource: "fedex_ltl_live" | "fallback_zone_matrix";
  /** Non-secret blocker when live rating failed / was skipped. */
  fallbackReason: string | null;
  /** FedEx answered HTTP 200 with a carrier ERROR / unserviceable body → Zone 4. */
  carrierRefused?: boolean;
}> {
  // Plugin ZIP-authoritative path omits city/state; resolve for zone-matrix banding
  // when live FedEx fails so NY/CA carts are not stuck on the default band-4 rate.
  let zoneState = input.state;

  const fallback = (fallbackReason: string | null) => {
    const f = computeZone3FallbackLtlRate({
      state: zoneState,
      pallets: input.pallets,
      residential: input.residential,
    });
    return {
      cost: f.cost,
      estimatedTransitDays: f.estimatedTransitDays,
      rateSource: "fallback_zone_matrix" as const,
      fallbackReason,
    };
  };

  /** Best-effort ZIP → state for zone banding (never throws). */
  const enrichZoneStateFromZip = async (): Promise<void> => {
    if (zoneState || !isCompleteUsZip5(input.destZip)) return;
    try {
      const place = await resolveFedExPostalPlace(
        {
          zip: input.destZip,
          label: "Destination",
          city: input.city,
          state: input.state,
          residential: input.residential,
        },
        input.deps.fedex?.fetch,
      );
      zoneState = place.stateOrProvinceCode;
    } catch {
      // Band 4 default remains acceptable; checkout must still get rates.
    }
  };

  // Mid-keystroke / partial ZIP: never call FedEx or Zippopotam — still return
  // zone-matrix rates so checkout is never blank while the shopper types.
  // Checked before forceFallback so tests/operators see the ZIP-specific reason.
  if (!isCompleteUsZip5(input.destZip)) {
    return fallback("Incomplete destination ZIP · enter 5 digits for live FedEx rate");
  }

  if (input.deps.forceFallback) {
    // Deterministic / offline: known-ZIP table only (no Zippopotam). Unit tests
    // inject fedex.fetch when they need network-backed zone banding.
    if (!zoneState && isCompleteUsZip5(input.destZip)) {
      if (input.deps.fedex?.fetch) {
        await enrichZoneStateFromZip();
      } else {
        try {
          zoneState = resolveFedExPostalPlaceSync({
            zip: input.destZip,
            label: "Destination",
            city: input.city,
            state: input.state,
          }).stateOrProvinceCode;
        } catch {
          // Band 4 default.
        }
      }
    }
    return fallback("Forced · forceFallback=true");
  }

  const env = input.deps.fedex?.env ?? process.env;
  if (!isFedExFreightConfigured(env)) {
    await enrichZoneStateFromZip();
    return fallback("Config · FedEx Freight credentials incomplete");
  }

  try {
    // Recipient city/state are resolved from destZip inside getFedExFreightQuote
    // (known table / Zippopotam). Checkout city/state are last-resort hints only.
    const quotePromise = getFedExFreightQuote(
      {
        originZip: input.originZip,
        destZip: input.destZip,
        destCity: input.city,
        destState: input.state,
        destResidential: input.residential,
        specialServices: input.residential
          ? [...FEDEX_LTL_SPECIAL_SERVICES]
          : FEDEX_LTL_SPECIAL_SERVICES.filter((s) => s !== "RESIDENTIAL_DELIVERY"),
        items: input.pallets.map((p) => ({
          weightLb: p.totalWeightLb,
          lengthIn: p.lengthIn,
          widthIn: p.widthIn,
          heightIn: p.heightIn,
          freightClass: p.freightClass || "175",
        })),
      },
      input.deps.fedex,
    );

    const timed = await Promise.race([
      quotePromise,
      new Promise<never>((_, reject) => {
        setTimeout(
          () => reject(new FedExFreightError("TIMEOUT", "FedEx Freight rating timed out.")),
          FEDEX_QUOTE_TIMEOUT_MS,
        );
      }),
    ]);

    // Residential / liftgate / call-before are requested as shipment special services,
    // so the live total is the carrier's own pass-through price (CA Reg 1628).
    return {
      cost: round2(timed.rate),
      estimatedTransitDays: timed.days,
      rateSource: "fedex_ltl_live",
      fallbackReason: null,
    };
  } catch (error: unknown) {
    if (error instanceof FedExFreightError && error.code === "CARRIER_REFUSED") {
      return {
        cost: 0,
        estimatedTransitDays: null,
        rateSource: "fallback_zone_matrix",
        fallbackReason: describeFedExFreightFailure(error).summary,
        carrierRefused: true,
      };
    }
    await enrichZoneStateFromZip();
    return fallback(describeFedExFreightFailure(error).summary);
  }
}

export type BuildPickupRatesOptions = {
  /**
   * @deprecated Showroom pickups retired from Woo checkout (v1.6.0).
   * Accepted for API compat; ignored — only Phoenix Factory Will Call is offered.
   */
  allowSolanaBeachPickup?: boolean;
};

/**
 * $0 pickup / will-call rates for Woo checkout.
 * v1.6.0+: Phoenix Factory Will Call only (Scottsdale / Solana Beach showroom
 * pickups retired from storefront; rate IDs remain for historical ASC606 detection).
 */
export function buildPickupRates(
  _options: BuildPickupRatesOptions = {},
): ShippingRateOption[] {
  return [
    {
      id: RATE_ID_WILLCALL_FACTORY_PHOENIX,
      label: RATE_LABEL_WILLCALL_FACTORY_PHOENIX,
      cost: 0,
      taxable: false,
      rateSource: "factory_will_call",
      estimatedTransitDays: 0,
      meta: {
        location: "factory_phoenix",
        postalCode: CCPATIO_FREIGHT_ORIGIN_ZIP,
        city: "Phoenix",
        state: "AZ",
        address: "2628 E Adams St, Phoenix, AZ 85043",
        pickupNote:
          "We will notify you as soon as fabrication and inspection are complete to schedule pickup.",
      },
    },
  ];
}

async function defaultLoadSectionalBundles(
  canonicalSkus: string[],
): Promise<Map<string, SectionalBundleConfig>> {
  const out = new Map<string, SectionalBundleConfig>();
  const unique = [...new Set(canonicalSkus.map(normalizeSku).filter(Boolean))];
  if (unique.length === 0) return out;
  if (
    !process.env.POSTGRES_URL?.trim() ||
    (process.env.VITEST === "true" && process.env.RUN_DB_TESTS !== "1")
  ) {
    return out;
  }
  try {
    const db = getDb();
    const rows = await db
      .select({
        globalSku: ecommerce_listings.global_sku,
        wooSku: ecommerce_listings.woo_sku,
        slots: ecommerce_listings.model_3d_material_slots,
      })
      .from(ecommerce_listings)
      .where(
        or(
          inArray(ecommerce_listings.global_sku, unique),
          inArray(ecommerce_listings.woo_sku, unique),
        ),
      );
    for (const row of rows) {
      const bundle = readSectionalBundleFromListingMeta(row.slots);
      if (!bundle) continue;
      const g = normalizeSku(row.globalSku);
      if (g) out.set(g, bundle);
      if (row.wooSku) {
        const w = normalizeSku(row.wooSku);
        if (w) out.set(w, bundle);
      }
    }
  } catch {
    // Non-fatal: quote continues with item-level dims.
  }
  return out;
}

export async function buildWooCheckoutQuote(
  request: QuoteRequestBody,
  deps: QuoteCatalogDeps = {
    resolveAliases: defaultResolveAliases,
    loadDims: defaultLoadDims,
  },
): Promise<ShippingQuoteResult> {
  const now = deps.now ?? Date.now;
  const originZip =
    deps.originZip ||
    process.env.CCPATIO_FREIGHT_ORIGIN_ZIP?.trim() ||
    CCPATIO_FREIGHT_ORIGIN_ZIP;

  const packagingWarnings: PackagingWarning[] = [];
  const requestItems = request.items.map((item) => {
    const normalized = normalizeParentShellSku(item.sku);
    if (!normalized.warning) return item;
    packagingWarnings.push(normalized.warning);
    return { ...item, sku: normalized.sku };
  });

  const initialSkus = requestItems.map((i) => normalizeSku(i.sku));
  const initialAliasMap = await deps.resolveAliases(initialSkus);
  const initialCanonicals = [
    ...new Set(
      initialSkus
        .map((s) => normalizeSku(initialAliasMap.get(s) ?? s))
        .flatMap((c) => [c, baseSkuWithoutFacing(c)]),
    ),
  ];

  // Expand any Multi-Piece Set / Sectional SKUs into their component SKUs (sku × qty)
  // so pallet consolidation and FedEx LTL weight/volume math sum all pieces accurately.
  const bundleLoader =
    deps.loadSectionalBundles ??
    (deps.loadDims === defaultLoadDims ? defaultLoadSectionalBundles : null);
  const bundleMap = bundleLoader
    ? await bundleLoader(initialCanonicals)
    : new Map<string, SectionalBundleConfig>();

  let effectiveItems: QuoteCartItem[] = requestItems;
  let aliasMap = initialAliasMap;
  let canonicals = initialCanonicals;

  if (bundleMap.size > 0) {
    const canonicalizedItems = requestItems.map((item) => ({
      sku: normalizeSku(initialAliasMap.get(normalizeSku(item.sku)) ?? item.sku),
      quantity: item.quantity,
    }));
    const { expandedItems, expandedSetSkus } = expandCartItemsForSectionalBundles(
      canonicalizedItems,
      bundleMap,
    );
    if (expandedSetSkus.length > 0) {
      effectiveItems = expandedItems.map((i) => ({
        sku: i.sku,
        quantity: i.quantity,
      }));
      const expandedSkus = effectiveItems.map((i) => normalizeSku(i.sku));
      aliasMap = await deps.resolveAliases(expandedSkus);
      canonicals = [
        ...new Set(
          expandedSkus
            .map((s) => normalizeSku(aliasMap.get(s) ?? s))
            .flatMap((c) => [c, baseSkuWithoutFacing(c)]),
        ),
      ];
    }
  }

  const dimMap = await deps.loadDims(canonicals);
  const resolved = resolveCartItems(effectiveItems, aliasMap, dimMap);
  const allItemsNotShipped =
    resolved.length > 0 && resolved.every((item) => item.shipMode === "not_shipped");

  const destZip =
    normalizeDestinationZip(request.destination.postcode) ||
    request.destination.postcode.trim();
  const residential = request.destination.residential !== false;
  // Empty strings from Woo/console must not count as supplied place fields.
  const destCity = optionalPlaceField(request.destination.city);
  const destState = optionalPlaceField(request.destination.state);

  const nowMs = now();
  const fedexEnv = resolveFedExFreightEnvironment(deps.fedex?.env);
  const quoteId = `ccp-ship-${randomUUID()}`;

  // Showroom pickups retired from Woo checkout (v1.6.0). Policy load retained only
  // so callers/tests that stub allowSolanaBeachPickup keep working; rates ignore it.
  void deps.allowSolanaBeachPickup;
  void deps.loadAllowSolanaBeachPickup;

  // Guard `not_shipped`-only (0 lb) carts (e.g. Quick-Dry Foam upgrade only) so
  // FedEx LTL never throws `positive(0)` into a $285–$625 freight fallback.
  if (allItemsNotShipped) {
    const expiresAt = new Date(nowMs + QUOTE_TTL_MS).toISOString();
    return {
      ok: true,
      quoteId,
      expiresAt,
      originZip,
      fedexEnvironment: fedexEnv,
      destination: {
        country: (request.destination.country || "US").toUpperCase(),
        state: (destState || "").toUpperCase(),
        postcode: destZip,
        city: destCity || "",
        residential,
      },
      palletSummary: {
        palletCount: 0,
        totalWeightLbs: 0,
        pallets: [],
        usedFallbackDims: false,
        parcelItemCount: 0,
      },
      rates: [
        {
          id: RATE_ID_NOT_SHIPPED_INCLUDED,
          label: RATE_LABEL_NOT_SHIPPED_INCLUDED,
          cost: 0,
          taxable: false,
          rateSource: "not_shipped_included",
          estimatedTransitDays: 0,
          meta: {
            notShippedOnly: true,
            palletCount: 0,
            totalWeightLbs: 0,
            quoteVerified: true,
            dimsVerified: true,
            ltlRateVerified: true,
            unverified: false,
          },
        },
        ...buildPickupRates(),
      ],
      integrity: {
        dimsVerified: true,
        ltlRateVerified: true,
        quoteVerified: true,
        reasons: [],
      },
      cacheHit: false,
    };
  }

  // Packet 1.1 packaging: crates / chair stacks / skids / co-loaded accessories.
  const packed = packHandlingUnits(resolved);
  packagingWarnings.push(...packed.warnings);
  const pallets: BuiltPallet[] = packed.handlingUnits;
  const { parcelItemCount, usedFallbackDims } = packed;
  const totalWeightLbs = round1(pallets.reduce((s, p) => s + p.totalWeightLb, 0));
  const palletSummary: ShippingQuoteResult["palletSummary"] = {
    palletCount: pallets.length,
    totalWeightLbs,
    pallets,
    usedFallbackDims,
    parcelItemCount,
  };
  const destinationOut: ShippingQuoteResult["destination"] = {
    country: (request.destination.country || "US").toUpperCase(),
    state: (destState || "").toUpperCase(),
    postcode: destZip,
    city: destCity || "",
    residential,
  };
  const warningsOut = packagingWarnings.length > 0 ? { packagingWarnings } : {};

  // Strict Step 0 → 5 zone precedence on NET catalog dims + PRE-coupon subtotal.
  const maxNetDimIn = resolved.reduce(
    (m, item) =>
      item.shipMode === "not_shipped"
        ? m
        : Math.max(m, item.lengthIn, item.widthIn, item.heightIn),
    0,
  );
  const subtotal = await resolvePreCouponSubtotal(request, requestItems, initialAliasMap, deps);
  const zone = routeFreightZone({
    destination: request.destination,
    maxNetDimIn,
    preCouponSubtotalUsd: subtotal.usd,
  });
  const ratingState = zone.state ?? destState;

  // Zone 4 hard-hold: `rates: []` + holdCode — never a $0 rate, never Will Call.
  // PR #13.1: the copy carries a `#CC-xxxx` reference that is also written to portal_audit_log.
  const recordConciergeHold = shouldUseDefaultConciergeHoldAudit(deps)
    ? writeConciergeHoldAuditEntry
    : (deps.recordConciergeHold ?? null);
  const holdResult = async (
    rawHold: ZoneHoldDecision,
    fallbackReason: string | null = null,
  ): Promise<ShippingQuoteResult> => {
    const hold = withCcQuoteReference(rawHold, quoteId);
    if (recordConciergeHold) {
      try {
        await recordConciergeHold({
          ccReference: hold.ccReference,
          quoteId,
          holdCode: hold.holdCode,
          holdReason: hold.holdReason,
          step: hold.step,
          destination: {
            country: destinationOut.country,
            state: destinationOut.state,
            postcode: destinationOut.postcode,
          },
          preCouponSubtotalUsd: Number.isFinite(subtotal.usd) ? subtotal.usd : null,
          items: requestItems.map((item) => ({ sku: item.sku, quantity: item.quantity })),
          fallbackReason,
        });
      } catch (error) {
        // A failed audit write must not turn a concierge hold into a priced rate.
        logError("shipping-concierge-hold-audit-failed", error, { quoteId, ccReference: hold.ccReference });
      }
    }
    return {
      ok: true,
      quoteId,
      expiresAt: new Date(nowMs + QUOTE_TTL_MS).toISOString(),
      originZip,
      fedexEnvironment: fedexEnv,
      destination: destinationOut,
      palletSummary,
      rates: [],
      holdCode: hold.holdCode,
      customerMessage: hold.customerMessage,
      ccReference: hold.ccReference,
      freightZone: hold.zone,
      ltlBlockedReason: hold.holdReason,
      freightConciergeNotice: hold.customerMessage,
      integrity: {
        dimsVerified: !usedFallbackDims,
        ltlRateVerified: false,
        quoteVerified: false,
        reasons: [hold.holdReason],
      },
      cacheHit: false,
      ...(fallbackReason ? { fallbackReason } : {}),
      ...warningsOut,
    };
  };
  if (zone.zone === "ZONE_4_HOLD") return holdResult(zone);

  const rateLtl = async (): Promise<{
    fedex: Awaited<ReturnType<typeof rateFedExOrFallback>>;
    cacheHit: boolean;
    expiresAtMs: number;
  }> => {
    const cachingEnabled =
      deps.nocache !== true &&
      deps.forceFallback !== true &&
      isCompleteUsZip5(destZip) &&
      (deps.useCache === true || deps.cache !== undefined || deps.fedex === undefined);
    const cache = deps.cache ?? defaultShippingQuoteCache;
    const cacheKey = cachingEnabled
      ? buildShippingQuoteCacheKey({
          originZip,
          destZip,
          residential,
          pallets,
          fedexEnvironment: fedexEnv,
        })
      : null;

    let expiresAtMs = nowMs + QUOTE_TTL_MS;

    const l2Cache: ShippingQuoteL2Cache | null =
      deps.l2Cache !== undefined
        ? deps.l2Cache
        : shouldUseDefaultPostgresQuoteCache(deps)
          ? defaultPostgresQuoteL2Cache
          : null;

    let cachedRate = cacheKey ? cache.get(cacheKey, nowMs) : null;
    if (!cachedRate && cacheKey && l2Cache) {
      try {
        const l2Hit = await l2Cache.get(cacheKey, nowMs);
        if (l2Hit && nowMs < l2Hit.expiresAtMs) {
          cachedRate = l2Hit;
          cache.set(cacheKey, l2Hit);
        }
      } catch {
        // Fail-open on L2 read error.
      }
    }

    if (cachedRate) {
      expiresAtMs = cachedRate.expiresAtMs;
      return {
        fedex: {
          cost: cachedRate.cost,
          estimatedTransitDays: cachedRate.estimatedTransitDays,
          rateSource: cachedRate.rateSource,
          fallbackReason: null,
        },
        cacheHit: true,
        expiresAtMs,
      };
    }

    const fedex = await rateFedExOrFallback({
      originZip,
      destZip,
      city: destCity,
      state: ratingState,
      residential,
      pallets,
      deps,
    });
    if (cacheKey && fedex.rateSource === "fedex_ltl_live") {
      const entry: CachedFedExRate = {
        cost: fedex.cost,
        estimatedTransitDays: fedex.estimatedTransitDays,
        rateSource: "fedex_ltl_live",
        cachedAtMs: nowMs,
        expiresAtMs,
      };
      cache.set(cacheKey, entry);
      if (l2Cache) {
        try {
          await l2Cache.set(cacheKey, destZip, entry);
        } catch {
          // Fail-open on L2 write error.
        }
      }
    }
    return { fedex, cacheHit: false, expiresAtMs };
  };

  const ltlRateOption = (
    fedex: Awaited<ReturnType<typeof rateFedExOrFallback>>,
    integrity: FreightQuoteIntegrity,
    cacheHit: boolean,
  ): ShippingRateOption => ({
    id: RATE_ID_FEDEX_LTL,
    // Live carrier rates and deterministic estimates never share a customer-facing
    // title; diagnostics stay in meta & integrity (never "fallback / dims" jargon).
    label: fedex.rateSource === "fedex_ltl_live" ? RATE_LABEL_FEDEX_LTL : RATE_LABEL_LTL_ESTIMATED,
    cost: fedex.cost,
    // 50-state freight taxability governed by TaxJar (PHP emits `'taxes' => ''`).
    // Will Call ($0) and `not_shipped_included` ($0) remain `taxable: false`.
    taxable: true,
    rateSource: fedex.rateSource,
    estimatedTransitDays: fedex.estimatedTransitDays,
    meta: {
      freightZone: "ZONE_3_LTL",
      residential,
      liftgate: true,
      palletCount: pallets.length,
      totalWeightLbs,
      quoteVerified: integrity.quoteVerified,
      dimsVerified: integrity.dimsVerified,
      ltlRateVerified: integrity.ltlRateVerified,
      unverified: !integrity.quoteVerified,
      usedFallbackDims,
      cacheHit,
      ...(fedex.rateSource === "fallback_zone_matrix" ? { fallbackRateUsed: true } : {}),
      ...(fedex.fallbackReason ? { fallbackReason: fedex.fallbackReason } : {}),
    },
  });

  if (zone.zone === "ZONE_3_LTL") {
    const ltl = await rateLtl();
    if (ltl.fedex.carrierRefused) {
      return holdResult(carrierUnserviceableHold(zone.state), ltl.fedex.fallbackReason);
    }
    const integrity = classifyFreightQuoteIntegrity({
      usedFallbackDims,
      rateSource: ltl.fedex.rateSource,
      forceFallback: deps.forceFallback === true,
      fallbackReason: ltl.fedex.fallbackReason,
    });
    return {
      ok: true,
      quoteId,
      expiresAt: new Date(ltl.expiresAtMs).toISOString(),
      originZip,
      fedexEnvironment: fedexEnv,
      destination: destinationOut,
      palletSummary,
      rates: [ltlRateOption(ltl.fedex, integrity, ltl.cacheHit), ...buildPickupRates()],
      integrity,
      cacheHit: ltl.cacheHit,
      freightZone: zone.zone,
      ...(ltl.fedex.fallbackReason ? { fallbackReason: ltl.fedex.fallbackReason } : {}),
      ...warningsOut,
    };
  }

  // Zones 1 / 2-AZ / 2 SoCal: CC Patio factory truck + 2-person crew (120" allowed).
  //
  // Look-Ahead 1.3 sales-tax note (TaxJar governs via `taxable: true`; no extra Woo
  // tax fields are emitted): White Glove is delivery by the retailer's own vehicle →
  // TaxJar code FR010000 (taxable in CA under Reg 1628 incl. placement; AZ separately
  // stated freight exempt under A.R.S. § 42-5061). Zone 3 FedEx LTL is common-carrier
  // pass-through → FR020100.
  const whiteGloveRate: ShippingRateOption =
    zone.zone === "ZONE_1_PHX"
      ? {
          id: RATE_ID_WHITE_GLOVE_PHX_METRO,
          label: RATE_LABEL_WHITE_GLOVE_PHX_METRO,
          cost: zone.whiteGloveUsd,
          taxable: true,
          rateSource: "white_glove_zone_matrix",
          estimatedTransitDays: null,
          meta: {
            freightZone: zone.zone,
            zoneStep: zone.step,
            preCouponSubtotalUsd: subtotal.usd,
            subtotalSource: subtotal.source,
            tierMaxSubtotalUsd: Number.isFinite(zone.tierMaxSubtotalUsd)
              ? zone.tierMaxSubtotalUsd
              : null,
            palletCount: pallets.length,
            totalWeightLbs,
            quoteVerified: subtotal.verified,
            unverified: !subtotal.verified,
          },
        }
      : {
          id: RATE_ID_WHITE_GLOVE_REGIONAL,
          label: RATE_LABEL_WHITE_GLOVE_REGIONAL,
          cost: zone.whiteGloveUsd,
          taxable: true,
          rateSource: "white_glove_zone_matrix",
          estimatedTransitDays: null,
          meta: {
            freightZone: zone.zone,
            zoneStep: zone.step,
            oneWayMiles: zone.oneWayMiles,
            usdPerMile: 3,
            mileageOriginZip: "85040",
            palletCount: pallets.length,
            totalWeightLbs,
            quoteVerified: true,
            unverified: false,
          },
        };

  if (zone.zone === "ZONE_2_SOCAL" && zone.offerCurbsideLtl) {
    const ltl = await rateLtl();
    if (!ltl.fedex.carrierRefused) {
      const integrity = classifyFreightQuoteIntegrity({
        usedFallbackDims,
        rateSource: ltl.fedex.rateSource,
        forceFallback: deps.forceFallback === true,
        fallbackReason: ltl.fedex.fallbackReason,
      });
      return {
        ok: true,
        quoteId,
        expiresAt: new Date(ltl.expiresAtMs).toISOString(),
        originZip,
        fedexEnvironment: fedexEnv,
        destination: destinationOut,
        palletSummary,
        rates: [
          whiteGloveRate,
          ltlRateOption(ltl.fedex, integrity, ltl.cacheHit),
          ...buildPickupRates(),
        ],
        integrity,
        cacheHit: ltl.cacheHit,
        freightZone: zone.zone,
        ...(ltl.fedex.fallbackReason ? { fallbackReason: ltl.fedex.fallbackReason } : {}),
        ...warningsOut,
      };
    }
  }

  const whiteGloveVerified = zone.zone !== "ZONE_1_PHX" || subtotal.verified;
  return {
    ok: true,
    quoteId,
    expiresAt: new Date(nowMs + QUOTE_TTL_MS).toISOString(),
    originZip,
    fedexEnvironment: fedexEnv,
    destination: destinationOut,
    palletSummary,
    rates: [whiteGloveRate, ...buildPickupRates()],
    integrity: {
      dimsVerified: !usedFallbackDims,
      ltlRateVerified: false,
      quoteVerified: whiteGloveVerified,
      reasons: whiteGloveVerified
        ? ["white_glove_zone_matrix"]
        : ["white_glove_zone_matrix", "pre_coupon_subtotal_unverified"],
    },
    cacheHit: false,
    freightZone: zone.zone,
    ...warningsOut,
  };
}

export type PreCouponSubtotal = {
  usd: number;
  source: "request" | "line_subtotal" | "catalog_price" | "mixed" | "line_total" | "unknown";
  /** False when any priced unit fell back to a post-coupon total or had no price. */
  verified: boolean;
};

/** Add-on / accessory lines: price is baked into the parent Woo line, never its own tier basis. */
const ADDON_PRICE_EXEMPT_RE = /^(?:ADD-|ADDON-|FIN-ESY-MIS-|FIN-SQB-MIS-|FIN-LMB-MIS-|FIN-ESY-CHS)/i;

/**
 * Zone 1 tier basis = `sum(unitRegularOrSalePriceWithAddons × qty)` BEFORE coupons.
 * Order: request `preCouponSubtotal` → per-line `line_subtotal` → Hub catalog unit
 * price × qty → post-coupon `line_total` (unverified) → unknown (unverified).
 */
export async function resolvePreCouponSubtotal(
  request: Pick<QuoteRequestBody, "preCouponSubtotal">,
  items: readonly QuoteCartItem[],
  aliasMap: Map<string, string>,
  deps: Pick<QuoteCatalogDeps, "loadUnitPrices" | "loadDims">,
): Promise<PreCouponSubtotal> {
  if (
    request.preCouponSubtotal != null &&
    Number.isFinite(request.preCouponSubtotal) &&
    request.preCouponSubtotal >= 0
  ) {
    return { usd: round2(request.preCouponSubtotal), source: "request", verified: true };
  }

  const needsCatalog = items.some(
    (i) => !(i.line_subtotal != null && Number.isFinite(i.line_subtotal)),
  );
  const loader =
    deps.loadUnitPrices ?? (deps.loadDims === defaultLoadDims ? defaultLoadUnitPrices : null);
  let prices = new Map<string, number>();
  if (needsCatalog && loader) {
    const keys = [
      ...new Set(
        items.flatMap((i) => {
          const raw = normalizeSku(i.sku);
          const canonical = normalizeSku(aliasMap.get(raw) ?? raw);
          return [raw, canonical, baseSkuWithoutFacing(canonical)];
        }),
      ),
    ];
    try {
      prices = await loader(keys);
    } catch {
      prices = new Map();
    }
  }

  const used = new Set<PreCouponSubtotal["source"]>();
  let verified = true;
  let sum = 0;
  for (const item of items) {
    const qty = Math.max(1, Math.floor(item.quantity));
    if (item.line_subtotal != null && Number.isFinite(item.line_subtotal)) {
      sum += item.line_subtotal;
      used.add("line_subtotal");
      continue;
    }
    const raw = normalizeSku(item.sku);
    const canonical = normalizeSku(aliasMap.get(raw) ?? raw);
    const unit =
      prices.get(raw) ?? prices.get(canonical) ?? prices.get(baseSkuWithoutFacing(canonical));
    if (unit != null && Number.isFinite(unit)) {
      sum += unit * qty;
      used.add("catalog_price");
      continue;
    }
    if (ADDON_PRICE_EXEMPT_RE.test(canonical)) continue;
    verified = false;
    if (item.line_total != null && Number.isFinite(item.line_total)) {
      sum += item.line_total;
      used.add("line_total");
    } else {
      used.add("unknown");
    }
  }

  const source: PreCouponSubtotal["source"] = used.has("unknown")
    ? "unknown"
    : used.has("line_total")
      ? "line_total"
      : used.size > 1
        ? "mixed"
        : (used.values().next().value ?? "unknown");
  return { usd: round2(sum), source, verified: verified && used.size > 0 };
}

/** Hub listing regular price (`aluminum_msrp`) or active lower sale price, by global/woo SKU. */
export async function defaultLoadUnitPrices(
  skus: string[],
): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  const unique = [...new Set(skus.map(normalizeSku).filter(Boolean))];
  if (unique.length === 0) return out;
  if (
    !process.env.POSTGRES_URL?.trim() ||
    (process.env.VITEST === "true" && process.env.RUN_DB_TESTS !== "1")
  ) {
    return out;
  }
  try {
    const db = getDb();
    const rows = await db
      .select({
        globalSku: ecommerce_listings.global_sku,
        wooSku: ecommerce_listings.woo_sku,
        regular: ecommerce_listings.aluminum_msrp,
        sale: ecommerce_listings.sale_price,
        saleEndsAt: ecommerce_listings.sale_ends_at,
      })
      .from(ecommerce_listings)
      .where(
        and(
          isNull(ecommerce_listings.archived_at),
          or(
            inArray(ecommerce_listings.global_sku, unique),
            inArray(ecommerce_listings.woo_sku, unique),
          ),
        ),
      );
    const nowMs = Date.now();
    for (const row of rows) {
      const regular = parseNum(row.regular);
      const sale = parseNum(row.sale);
      const saleActive =
        sale != null &&
        (row.saleEndsAt == null || new Date(row.saleEndsAt).getTime() > nowMs) &&
        (regular == null || sale < regular);
      const price = saleActive ? sale : regular;
      if (price == null) continue;
      out.set(normalizeSku(row.globalSku), price);
      if (row.wooSku) out.set(normalizeSku(row.wooSku), price);
    }
    const missing = unique.filter((s) => !out.has(s));
    if (missing.length > 0) {
      const hubRows = await db
        .select({ globalSku: finished_goods_catalog.global_sku, msrp: finished_goods_catalog.msrp })
        .from(finished_goods_catalog)
        .where(inArray(finished_goods_catalog.global_sku, missing));
      for (const row of hubRows) {
        const msrp = parseNum(row.msrp);
        if (msrp != null) out.set(normalizeSku(row.globalSku), msrp);
      }
    }
  } catch {
    // Unknown prices → Zone 1 tier flagged unverified (never blocks checkout).
  }
  return out;
}

/** Stable cache key helper (also used by WP plugin docs / tests). */
export function quoteRequestFingerprint(body: QuoteRequestBody): string {
  return createHash("md5")
    .update(
      JSON.stringify({
        destination: body.destination,
        items: body.items
          .map((i) => ({ sku: normalizeSku(i.sku), quantity: i.quantity }))
          .sort((a, b) => a.sku.localeCompare(b.sku)),
      }),
    )
    .digest("hex");
}

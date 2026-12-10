/**
 * Mia-locked 4-Zone freight router (Wave 3A Look-Ahead 1.1 / 1.2).
 *
 * Pure + deterministic (zero network): evaluates a destination in strict
 * Step 0 → Step 5 precedence so Catalina Island (90704), PO Boxes, military
 * and non-contiguous destinations can never leak into Zone 2 SoCal prefix
 * matching, and out-of-region 120" tables never get a purchasable LTL rate.
 *
 *   Step 0  Zone 4 hard-hold (address / ferry / territory denylist)
 *   Step 1  Zone 1 Metro Phoenix + Scottsdale White-Glove (subtotal tiers)
 *   Step 2  Zone 2-AZ outer Arizona ≤ 220 hwy mi from 85040 ($3/mi, min $275)
 *   Step 3  Zone 2 Southern California ($3/mi from 85040; small-order LTL option)
 *   Step 4  Zone 4 out-of-region 120" (≥ 114" net) hard-hold
 *   Step 5  Zone 3 contiguous-48 FedEx LTL
 */
import { lookupUsZipPlace } from "@/lib/freight/us-zip-lookup";

/** South Phoenix factory used for White-Glove one-way highway mileage. */
export const WHITE_GLOVE_MILEAGE_ORIGIN_ZIP = "85040";
export const WHITE_GLOVE_USD_PER_MILE = 3;
export const WHITE_GLOVE_REGIONAL_MIN_USD = 275;
/** Zone 2-AZ corridor cutoff (one-way highway miles from 85040). */
export const ZONE_2_AZ_MAX_MILES = 220;
/** Net GREATEST(L, W, H) at/over which out-of-region carts hard-hold. */
export const OVERSIZED_120_NET_DIM_IN = 114;
/** Zone 2 small-order valve: also offer curbside LTL below this pre-coupon subtotal… */
export const ZONE_2_SMALL_ORDER_SUBTOTAL_USD = 3500;
/** …when every item's net GREATEST(L, W, H) is below this. */
export const ZONE_2_SMALL_ORDER_MAX_DIM_IN = 96;

/** Zone 1 tiers on the PRE-coupon merchandise subtotal (truck cube / crew proxy). */
export const ZONE_1_WHITE_GLOVE_TIERS: ReadonlyArray<{ maxSubtotalUsd: number; costUsd: number }> = [
  { maxSubtotalUsd: 20_000, costUsd: 250 },
  { maxSubtotalUsd: 50_000, costUsd: 500 },
  { maxSubtotalUsd: 80_000, costUsd: 750 },
  { maxSubtotalUsd: Number.POSITIVE_INFINITY, costUsd: 1200 },
];

export type ShippingHoldCode =
  | "CONCIERGE_UNSERVICEABLE_ZIP"
  | "CONCIERGE_OVERSIZED_120"
  | "QUOTE_TRANSIENT_ERROR";

export type ZoneHoldReason =
  | "non_us_destination"
  | "po_box_not_supported"
  | "military_apo_fpo_dpo"
  | "non_contiguous_us"
  | "island_ferry_zip"
  | "oversized_120"
  | "carrier_unserviceable";

export const CONTIGUOUS_48_PLUS_DC: ReadonlySet<string> = new Set([
  "AL", "AZ", "AR", "CA", "CO", "CT", "DE", "DC", "FL", "GA", "ID", "IL", "IN", "IA", "KS",
  "KY", "LA", "ME", "MD", "MA", "MI", "MN", "MS", "MO", "MT", "NE", "NV", "NH", "NJ", "NM",
  "NY", "NC", "ND", "OH", "OK", "OR", "PA", "RI", "SC", "SD", "TN", "TX", "UT", "VT", "VA",
  "WA", "WV", "WI", "WY",
]);

const MILITARY_STATES = new Set(["AA", "AE", "AP"]);

/** PO Box / military mail on address_1 or address_2 (Packet 1.3). */
export const PO_BOX_OR_MILITARY_RE =
  /\b(?:p\.?\s*o\.?\s*box|post\s*office\s*box|p\.?\s*o\.?\s*b\.?\s*\d+|apo|fpo|dpo)\b/i;

/** Continental ferry / auto-free / customs-enclave ZIPs (Packet 1.3). */
export const UNSERVICEABLE_ISLAND_ZIPS: ReadonlySet<string> = new Set([
  "90704", // Avalon / Catalina Island CA
  "02554", "02564", "02584", "02535", "02539", "02552", "02557", "02568", "02573", "02575", "02713", // Nantucket, Martha's Vineyard, Cuttyhunk MA
  "98222", "98243", "98245", "98250", "98261", "98262", "98279", "98280", "98286", "98297", "98070", "98303", "98281", // San Juans, Vashon, Point Roberts WA
  "02807", "11964", "11965", "06390", // Block Island RI, Shelter & Fishers Island NY
  "49757", "43436", "43438", "43456", // Mackinac Island MI, Lake Erie Islands OH
  "27960", "28461", "33921", "33924", // Ocracoke & Bald Head NC, Boca Grande & Captiva/Useppa FL
  "04019", "04050", "04108", "04109", "04851", "04863", // Maine ferry islands
]);

/** 853xx western-desert outliers that are NOT Zone 1 (Ajo, Cibola, Ehrenberg, Parker, Quartzsite, Salome, Wenden, Yuma). */
export const ZONE_1_EXCLUDED_853_ZIPS: ReadonlySet<string> = new Set([
  "85321", "85328", "85334", "85344", "85346", "85348", "85357", "85359",
  "85364", "85365", "85366", "85367",
]);

/** Pinal metro (Gold Canyon / Apache Junction / Maricopa / Queen Creek / San Tan Valley). */
export const ZONE_1_PINAL_METRO_ZIPS: ReadonlySet<string> = new Set([
  "85118", "85119", "85120", "85138", "85139", "85140", "85142", "85143",
]);

/** Eastern Sierra 935xx (Big Pine, Bishop, Independence, Lone Pine, Mammoth Lakes) → Zone 3. */
export const ZONE_2_EXCLUDED_935_ZIPS: ReadonlySet<string> = new Set([
  "93513", "93514", "93526", "93545", "93546",
]);

/**
 * Offline one-way highway miles from 85040 (I-10 / I-8 / I-17 calibrated).
 * Zone 1 prefixes are listed for completeness; they never price by mileage.
 */
export const ZIP3_HIGHWAY_MILES_FROM_85040: Readonly<Record<string, number>> = {
  // Arizona
  "850": 12,
  "851": 52,
  "852": 22,
  "853": 35,
  "855": 95,
  "856": 125,
  "857": 114,
  "859": 180,
  "860": 148,
  "863": 110,
  "864": 202,
  "865": 255,
  // Southern California (Zone 2)
  "900": 384,
  "901": 384,
  "902": 386,
  "903": 386,
  "904": 392,
  "905": 388,
  "906": 378,
  "907": 380,
  "908": 382,
  "910": 378,
  "911": 378,
  "912": 384,
  "913": 392,
  "914": 392,
  "915": 386,
  "916": 390,
  "917": 370,
  "918": 374,
  "919": 360,
  "920": 356,
  "921": 355,
  "922": 265,
  "923": 322,
  "924": 328,
  "925": 325,
  "926": 368,
  "927": 366,
  "928": 362,
  "930": 440,
  "931": 455,
  "934": 525,
  "935": 405,
};

export const ZIP5_HIGHWAY_MILES_OVERRIDES: Readonly<Record<string, number>> = {
  // Arizona corridor
  "85321": 125, // Ajo
  "85328": 175, // Cibola
  "85334": 150, // Ehrenberg
  "85344": 160, // Parker
  "85346": 125, // Quartzsite
  "85348": 100, // Salome
  "85357": 110, // Wenden
  "85359": 184, // Yuma
  "85364": 184,
  "85365": 184,
  "85366": 184,
  "85367": 184,
  "85541": 92, // Payson
  "85547": 92,
  "86001": 148, // Flagstaff
  "86004": 148,
  "86005": 148,
  "86015": 148,
  "86017": 148,
  "86040": 272, // Page (> 220 → Zone 3)
  "86044": 245,
  "86045": 225, // Tuba City
  "86033": 300, // Kayenta
  "86301": 102, // Prescott
  "86336": 118, // Sedona
  "86442": 236, // Bullhead City (> 220 → Zone 3)
  // Southern California
  "92225": 152, // Blythe
  "92075": 356, // Solana Beach (Look-Ahead calibration → $1,068)
  "93534": 388, // Lancaster / Palmdale
  "93535": 388,
  "93536": 388,
  "93550": 388,
  "93551": 388,
  "93552": 388,
};

export type ZoneRouterDestination = {
  country?: string;
  state?: string;
  postcode: string;
  address_1?: string;
  address_2?: string;
};

export type ZoneRouterInput = {
  destination: ZoneRouterDestination;
  /** Largest net GREATEST(L, W, H) across physical cart items (catalog_ship_profiles). */
  maxNetDimIn: number;
  /** Pre-coupon merchandise subtotal (line_items[].subtotal, never post-coupon total). */
  preCouponSubtotalUsd: number;
};

export type ZoneHoldDecision = {
  zone: "ZONE_4_HOLD";
  step: 0 | 4;
  holdCode: Exclude<ShippingHoldCode, "QUOTE_TRANSIENT_ERROR">;
  holdReason: ZoneHoldReason;
  customerMessage: string;
  state: string | null;
};

export type ZoneDecision =
  | ZoneHoldDecision
  | {
      zone: "ZONE_1_PHX";
      step: 1;
      state: "AZ";
      whiteGloveUsd: number;
      tierMaxSubtotalUsd: number;
    }
  | {
      zone: "ZONE_2_AZ";
      step: 2;
      state: "AZ";
      oneWayMiles: number;
      whiteGloveUsd: number;
    }
  | {
      zone: "ZONE_2_SOCAL";
      step: 3;
      state: "CA";
      oneWayMiles: number;
      whiteGloveUsd: number;
      /** Small-order valve: also return Zone 3 curbside LTL as a second option. */
      offerCurbsideLtl: boolean;
    }
  | {
      zone: "ZONE_3_LTL";
      step: 5;
      state: string | null;
      /** True when the ZIP is incomplete (mid-keystroke) — no zone hold applied yet. */
      provisional: boolean;
    };

export const CONCIERGE_PHONE_DISPLAY = "(480) 949-4500";

export const HOLD_CUSTOMER_MESSAGES: Readonly<Record<ZoneHoldReason, string>> = {
  non_us_destination: `International freight requires a custom White-Glove freight quote — please call CC Patio Concierge at ${CONCIERGE_PHONE_DISPLAY}.`,
  po_box_not_supported: `Freight delivery requires a physical street address (PO Boxes cannot receive furniture freight). Enter a street address or call CC Patio Concierge at ${CONCIERGE_PHONE_DISPLAY}.`,
  military_apo_fpo_dpo: `APO / FPO / DPO military addresses require a custom freight quote — please call CC Patio Concierge at ${CONCIERGE_PHONE_DISPLAY}.`,
  non_contiguous_us: `Hawaii, Alaska and U.S. territory deliveries require a custom ocean or air freight quote — please call CC Patio Concierge at ${CONCIERGE_PHONE_DISPLAY}.`,
  island_ferry_zip: `Island / ferry-served destination — White-Glove Freight Quote Required. Please call CC Patio Concierge at ${CONCIERGE_PHONE_DISPLAY}.`,
  oversized_120: `Oversized 120" Artisan Table / Custom Destination — White-Glove Freight Quote Required.`,
  carrier_unserviceable: `Specialty delivery destination — White-Glove Freight Quote Required. Please call CC Patio Concierge at ${CONCIERGE_PHONE_DISPLAY}.`,
};

function holdDecision(
  step: 0 | 4,
  holdReason: ZoneHoldReason,
  state: string | null,
): ZoneHoldDecision {
  return {
    zone: "ZONE_4_HOLD",
    step,
    holdCode: holdReason === "oversized_120" ? "CONCIERGE_OVERSIZED_120" : "CONCIERGE_UNSERVICEABLE_ZIP",
    holdReason,
    customerMessage: HOLD_CUSTOMER_MESSAGES[holdReason],
    state,
  };
}

/**
 * PR #13.1 Day-1 attribution: short concierge reference derived from the quote id
 * (`ccp-ship-<uuid>` → `#CC-` + last 4 hex of the uuid, upper-cased). The customer reads it to
 * the concierge; the full quote id is kept in `portal_audit_log` to disambiguate collisions.
 */
export function ccQuoteReference(quoteId: string): string {
  const hex = String(quoteId ?? "")
    .replace(/^ccp-ship-/i, "")
    .replace(/[^0-9a-f]/gi, "");
  return `#CC-${(hex.slice(-4) || "0000").toUpperCase().padStart(4, "0")}`;
}

/** Zone-4 hold carrying the `#CC-xxxx` reference in its customer-facing copy (idempotent). */
export function withCcQuoteReference(
  hold: ZoneHoldDecision,
  quoteId: string,
): ZoneHoldDecision & { ccReference: string } {
  const ccReference = ccQuoteReference(quoteId);
  const base = hold.customerMessage.replace(/\s*Reference #CC-[0-9A-F]{4}\.?$/, "");
  return { ...hold, ccReference, customerMessage: `${base} Reference ${ccReference}.` };
}

/** Carrier HTTP-200 refusal (FedEx alert / unserviceable body) → Zone 4. */
export function carrierUnserviceableHold(state: string | null): ZoneHoldDecision {
  return holdDecision(0, "carrier_unserviceable", state);
}

function zip5Of(postcode: string): string {
  return String(postcode ?? "").replace(/\D/g, "").slice(0, 5);
}

/** ZIP-authoritative state (Woo checkout AJAX often carries a stale state). */
export function resolveDestinationState(destination: ZoneRouterDestination): string | null {
  const zip5 = zip5Of(destination.postcode);
  const zip3 = zip5.slice(0, 3);
  if (zip5.length === 5) {
    if (zip3 === "340") return "AA";
    const place = lookupUsZipPlace(zip5);
    if (place) return place.state;
  }
  const st = (destination.state ?? "").trim().toUpperCase();
  return /^[A-Z]{2}$/.test(st) ? st : null;
}

/** One-way highway miles from 85040 (ZIP5 override → ZIP3 table), or null if uncalibrated. */
export function lookupHighwayMilesFrom85040(zip5Raw: string): number | null {
  const zip5 = zip5Of(zip5Raw);
  if (zip5.length !== 5) return null;
  const override = ZIP5_HIGHWAY_MILES_OVERRIDES[zip5];
  if (override != null) return override;
  return ZIP3_HIGHWAY_MILES_FROM_85040[zip5.slice(0, 3)] ?? null;
}

/** `round(oneWayMiles × $3.00)` with the regional $275 floor. */
export function computeRegionalWhiteGloveUsd(oneWayMiles: number): number {
  return Math.max(WHITE_GLOVE_REGIONAL_MIN_USD, Math.round(oneWayMiles * WHITE_GLOVE_USD_PER_MILE));
}

export function computeZone1WhiteGloveTier(preCouponSubtotalUsd: number): {
  costUsd: number;
  maxSubtotalUsd: number;
} {
  const basis = Number.isFinite(preCouponSubtotalUsd) ? Math.max(0, preCouponSubtotalUsd) : 0;
  const cents = Math.round(basis * 100);
  for (const tier of ZONE_1_WHITE_GLOVE_TIERS) {
    if (cents <= Math.round(tier.maxSubtotalUsd * 100)) {
      return { costUsd: tier.costUsd, maxSubtotalUsd: tier.maxSubtotalUsd };
    }
  }
  const last = ZONE_1_WHITE_GLOVE_TIERS[ZONE_1_WHITE_GLOVE_TIERS.length - 1]!;
  return { costUsd: last.costUsd, maxSubtotalUsd: last.maxSubtotalUsd };
}

export function isZone1MetroZip(zip5: string): boolean {
  if (ZONE_1_PINAL_METRO_ZIPS.has(zip5)) return true;
  const zip3 = zip5.slice(0, 3);
  if (zip3 !== "850" && zip3 !== "852" && zip3 !== "853") return false;
  return !ZONE_1_EXCLUDED_853_ZIPS.has(zip5);
}

export function isZone2SoCalZip(zip5: string): boolean {
  const zip3 = Number(zip5.slice(0, 3));
  if (!Number.isInteger(zip3) || zip3 < 900 || zip3 > 935) return false;
  if (zip3 === 932 || zip3 === 933) return false;
  if (ZONE_2_EXCLUDED_935_ZIPS.has(zip5)) return false;
  return true;
}

/** Strict Step 0 → Step 5 precedence. */
export function routeFreightZone(input: ZoneRouterInput): ZoneDecision {
  const { destination } = input;
  const maxNetDimIn = Number.isFinite(input.maxNetDimIn) ? input.maxNetDimIn : 0;
  const country = (destination.country ?? "US").trim().toUpperCase();
  const zip5 = zip5Of(destination.postcode);
  const state = resolveDestinationState(destination);

  // Step 0 — hard address / ferry / territory denylist.
  if (country && country !== "US" && country !== "USA") {
    return holdDecision(0, "non_us_destination", state);
  }
  const addr1 = (destination.address_1 ?? "").trim();
  const addr2 = (destination.address_2 ?? "").trim();
  if (PO_BOX_OR_MILITARY_RE.test(addr1) || PO_BOX_OR_MILITARY_RE.test(addr2)) {
    const military = /\b(?:apo|fpo|dpo)\b/i.test(`${addr1} ${addr2}`);
    return holdDecision(0, military ? "military_apo_fpo_dpo" : "po_box_not_supported", state);
  }
  if (state && MILITARY_STATES.has(state)) {
    return holdDecision(0, "military_apo_fpo_dpo", state);
  }
  if (zip5.length === 5 && UNSERVICEABLE_ISLAND_ZIPS.has(zip5)) {
    return holdDecision(0, "island_ferry_zip", state);
  }
  if (state && !CONTIGUOUS_48_PLUS_DC.has(state)) {
    return holdDecision(0, "non_contiguous_us", state);
  }

  // Mid-keystroke ZIP: no zone can be proven yet — never hard-hold on a guess.
  if (zip5.length !== 5) {
    return { zone: "ZONE_3_LTL", step: 5, state, provisional: true };
  }

  // Step 1 — Zone 1 Metro Phoenix / Scottsdale.
  if (state === "AZ" && isZone1MetroZip(zip5)) {
    const tier = computeZone1WhiteGloveTier(input.preCouponSubtotalUsd);
    return {
      zone: "ZONE_1_PHX",
      step: 1,
      state: "AZ",
      whiteGloveUsd: tier.costUsd,
      tierMaxSubtotalUsd: tier.maxSubtotalUsd,
    };
  }

  // Step 2 — Zone 2-AZ corridor (≤ 220 hwy mi from 85040).
  if (state === "AZ") {
    const miles = lookupHighwayMilesFrom85040(zip5);
    if (miles != null && miles <= ZONE_2_AZ_MAX_MILES) {
      return {
        zone: "ZONE_2_AZ",
        step: 2,
        state: "AZ",
        oneWayMiles: miles,
        whiteGloveUsd: computeRegionalWhiteGloveUsd(miles),
      };
    }
  }

  // Step 3 — Zone 2 Southern California.
  if (state === "CA" && isZone2SoCalZip(zip5)) {
    const miles = lookupHighwayMilesFrom85040(zip5);
    if (miles != null) {
      return {
        zone: "ZONE_2_SOCAL",
        step: 3,
        state: "CA",
        oneWayMiles: miles,
        whiteGloveUsd: computeRegionalWhiteGloveUsd(miles),
        offerCurbsideLtl:
          input.preCouponSubtotalUsd < ZONE_2_SMALL_ORDER_SUBTOTAL_USD &&
          maxNetDimIn < ZONE_2_SMALL_ORDER_MAX_DIM_IN,
      };
    }
  }

  // Step 4 — out-of-region 120" hard-hold.
  if (maxNetDimIn >= OVERSIZED_120_NET_DIM_IN) {
    return holdDecision(4, "oversized_120", state);
  }

  // Step 5 — Zone 3 contiguous-48 FedEx LTL.
  return { zone: "ZONE_3_LTL", step: 5, state, provisional: false };
}

import type {
  QuoteLineItem,
  RateQuote,
  RateQuoteRequest,
  RateQuoteResponse,
} from "@/types/priority1-ltl.generated";

export type {
  AccessorialService,
  ApiConfiguration,
  Charge,
  FreightClassType,
  Message,
  PackagingType,
  QuoteEnhancedHandlingUnit,
  QuoteLineItem,
  QuotePackage,
  RateQuote,
  RateQuoteDetail,
  RateQuoteError,
  RateQuoteRequest,
  RateQuoteRequestDetail,
  RateQuoteResponse,
} from "@/types/priority1-ltl.generated";

/** How a CC Patio order leaves the dock. */
export type FulfillmentMethod =
  | "LOCAL_WHITE_GLOVE"
  | "INTERNAL_FLEET"
  | "INTERNAL_FLEET_CURBSIDE"
  | "INTERNAL_FLEET_WHITE_GLOVE"
  | "INTERNAL_FLEET_FLAT_RATE"
  | "PRIORITY1_LTL";

/**
 * Post-quote fulfillment routing for Arizona books / shipping revenue recognition.
 * Customer-quoted shipping cents stay intact when switching to Factory Delivery Team.
 */
export type FulfillmentCarrierMode = "FEDEX_LTL" | "FACTORY_DELIVERY_TEAM";

export const DEFAULT_FULFILLMENT_CARRIER_MODE: FulfillmentCarrierMode = "FEDEX_LTL";

export function isFulfillmentCarrierMode(value: unknown): value is FulfillmentCarrierMode {
  return value === "FEDEX_LTL" || value === "FACTORY_DELIVERY_TEAM";
}

export type FulfillmentCarrierRouting = {
  fulfillmentCarrierMode: FulfillmentCarrierMode;
  /** Customer-quoted shipping total preserved across mode switches. */
  shippingAmountCents: number;
  /** Optional dispatch manual adjustment (still customer-facing shipping cents). */
  dispatchShippingAdjustmentCents?: number;
};

/**
 * Map a quoted dock method onto the post-quote carrier-mode toggle default.
 * Fleet / white-glove → FACTORY_DELIVERY_TEAM; LTL / FedEx → FEDEX_LTL.
 */
export function defaultFulfillmentCarrierMode(
  method: FulfillmentMethod | null | undefined,
): FulfillmentCarrierMode {
  if (!method) return DEFAULT_FULFILLMENT_CARRIER_MODE;
  if (method === "PRIORITY1_LTL") return "FEDEX_LTL";
  if (
    method === "INTERNAL_FLEET" ||
    method === "INTERNAL_FLEET_CURBSIDE" ||
    method === "INTERNAL_FLEET_WHITE_GLOVE" ||
    method === "INTERNAL_FLEET_FLAT_RATE" ||
    method === "LOCAL_WHITE_GLOVE"
  ) {
    return "FACTORY_DELIVERY_TEAM";
  }
  return DEFAULT_FULFILLMENT_CARRIER_MODE;
}

/**
 * Post-quote override: elect Factory Delivery Team (or back to FedEx LTL) while
 * preserving the customer-quoted shipping cents. Optional dispatch adjustment
 * replaces the preserved total when provided as a non-negative integer.
 */
export function applyFulfillmentCarrierModeOverride(input: {
  current: FulfillmentCarrierRouting;
  nextMode: FulfillmentCarrierMode;
  dispatchShippingAdjustmentCents?: number | null;
}): FulfillmentCarrierRouting {
  if (!isFulfillmentCarrierMode(input.nextMode)) {
    throw new TypeError("nextMode must be FEDEX_LTL or FACTORY_DELIVERY_TEAM");
  }
  const preserved = input.current.shippingAmountCents;
  if (typeof preserved !== "number" || !Number.isSafeInteger(preserved) || preserved < 0) {
    throw new RangeError("shippingAmountCents must be a non-negative safe integer");
  }
  const adj = input.dispatchShippingAdjustmentCents;
  if (adj != null) {
    if (typeof adj !== "number" || !Number.isSafeInteger(adj) || adj < 0) {
      throw new RangeError(
        "dispatchShippingAdjustmentCents must be a non-negative safe integer when set",
      );
    }
    return {
      fulfillmentCarrierMode: input.nextMode,
      shippingAmountCents: adj,
      dispatchShippingAdjustmentCents: adj,
    };
  }
  return {
    fulfillmentCarrierMode: input.nextMode,
    shippingAmountCents: preserved,
    ...(input.current.dispatchShippingAdjustmentCents != null
      ? {
          dispatchShippingAdjustmentCents:
            input.current.dispatchShippingAdjustmentCents,
        }
      : {}),
  };
}

export function dollarsToShippingCents(usd: number): number {
  if (!Number.isFinite(usd) || usd < 0) {
    throw new RangeError("usd must be a finite non-negative number");
  }
  return Math.round((usd + Number.EPSILON) * 100);
}

/**
 * Accessorials we send for residential patio delivery.
 * RESDEL residential, LGDEL liftgate, APPT appointment.
 */
export type Priority1AccessorialCode = "RESDEL" | "LGDEL" | "APPT";

/** One product sitting on a shared skid. Dimensions are inches, weight is pounds. */
export type FreightSkidItem = {
  freightClass: string;
  weight: number;
  length: number;
  width: number;
  height: number;
  packagingType: "Pallet";
  isStackable: boolean;
};

/** Products that ship together as a single physical skid. */
export type FreightSkid = {
  items: FreightSkidItem[];
};

/** Spec names used by the mixed-skid rater. */
export type Priority1QuoteLineItem = QuoteLineItem;
export type Priority1RateQuote = RateQuote;
export type Priority1RateQuoteRequest = RateQuoteRequest;
export type Priority1RateQuoteResponse = RateQuoteResponse;

export type Priority1QuoteResult = {
  request: RateQuoteRequest;
  response: RateQuoteResponse;
};

export type FulfillmentCarrierQuote = {
  id: number;
  carrierName: string;
  carrierCode: string;
  transitDays: number | null;
  serviceLevel: string | null;
  brokerTotalUsd: number;
  customerTotalUsd: number;
};

export type FulfillmentOption = {
  method: FulfillmentMethod;
  /** Customer price. Fleet uses the logistics tariff. Null only when a price was not produced. */
  priceUsd: number | null;
  currency: "USD";
  summary: string;
  carriers?: FulfillmentCarrierQuote[];
};

export type FulfillmentPlan = {
  originZip: string;
  destinationZip: string;
  distanceMiles: number;
  options: FulfillmentOption[];
};

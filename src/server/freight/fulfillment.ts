import { getLogisticsSettings } from "@/server/actions/logistics";
import {
  fleetCustomerTotal,
  requireFleetTariff,
} from "@/server/freight/fleet-tariff";
import {
  CC_PATIO_PICKUP_ZIP,
  FreightRatingError,
  getPriority1Quote,
} from "@/server/freight/priority1";
import type {
  FreightSkid,
  FulfillmentCarrierQuote,
  FulfillmentOption,
  FulfillmentPlan,
  Priority1AccessorialCode,
  Priority1QuoteResult,
} from "@/types/freight";
import {
  applyFulfillmentCarrierModeOverride,
  defaultFulfillmentCarrierMode,
  dollarsToShippingCents,
} from "@/types/freight";
import type { RateQuote } from "@/types/priority1-ltl.generated";
import { logError } from "@/lib/log/structured";
import { rateFedExCarrier } from "@/server/freight/fedex-carrier";

/** Re-export pure carrier-mode helpers for server Dispatch / ledger callers. */
export {
  applyFulfillmentCarrierModeOverride,
  defaultFulfillmentCarrierMode,
  dollarsToShippingCents,
};

const RESIDENTIAL_DELIVERY: Priority1AccessorialCode[] = [
  "RESDEL",
  "LGDEL",
  "APPT",
];

function money(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

function markedUp(brokerTotal: number, markupPct: number): number {
  return money(brokerTotal * (1 + markupPct / 100));
}

function carrierQuote(
  quote: RateQuote,
  markupPct: number,
): FulfillmentCarrierQuote {
  const brokerTotal = quote.rateQuoteDetail?.total;
  if (brokerTotal == null || !Number.isFinite(brokerTotal) || brokerTotal < 0) {
    throw new FreightRatingError(
      `Priority1 quote ${quote.id} (${quote.carrierCode}) is missing an all-in total`,
    );
  }
  return {
    id: quote.id ?? 0,
    carrierName: quote.carrierName ?? "",
    carrierCode: quote.carrierCode ?? "",
    transitDays: quote.transitDays ?? null,
    serviceLevel: quote.serviceLevel ?? null,
    brokerTotalUsd: money(brokerTotal),
    customerTotalUsd: markedUp(brokerTotal, markupPct),
  };
}

function shipmentWeightLb(skid: FreightSkid): number {
  return skid.items.reduce((sum, item) => sum + item.weight, 0);
}

async function priority1Option(
  destZip: string,
  skid: FreightSkid,
  accessorials: readonly Priority1AccessorialCode[],
  markupPct: number,
): Promise<FulfillmentOption> {
  const [p1Result, fedexResult] = await Promise.allSettled([
    getPriority1Quote(skid, CC_PATIO_PICKUP_ZIP, destZip, accessorials),
    rateFedExCarrier(skid, destZip, markupPct),
  ]);

  const carriers: FulfillmentCarrierQuote[] = [];

  if (p1Result.status === "fulfilled") {
    const quoted = p1Result.value;
    const p1Carriers = (quoted.response.rateQuotes ?? [])
      .map((quote) => carrierQuote(quote, markupPct));
    carriers.push(...p1Carriers);
  } else {
    logError("freight-carrier-failed", p1Result.reason, { carrier: "priority1" });
  }

  if (fedexResult.status === "fulfilled") {
    // null means FedEx is not configured (already logged); it is omitted, never faked.
    if (fedexResult.value) carriers.push(fedexResult.value);
  } else {
    logError("freight-carrier-failed", fedexResult.reason, { carrier: "fedex_freight" });
  }

  carriers.sort((left, right) => left.customerTotalUsd - right.customerTotalUsd);

  if (carriers.length === 0) {
    const reasons = [];
    if (p1Result.status === "rejected") reasons.push(String(p1Result.reason));
    if (fedexResult.status === "rejected") reasons.push(String(fedexResult.reason));
    const detail = reasons.length > 0 ? ` ${reasons.join(" ")}` : "";
    throw new FreightRatingError(`No carriers returned rate quotes.${detail}`);
  }

  const lowest = carriers[0];
  return {
    method: "PRIORITY1_LTL", // Keeping existing method string to avoid breaking downstream
    priceUsd: lowest.customerTotalUsd,
    currency: "USD",
    summary: `LTL from ${lowest.carrierName} · Standard Curbside Delivery`,
    carriers,
  };
}

/**
 * Hybrid routing:
 * - inside the local radius: white-glove at the configured fee
 * - inside the fleet radius: company truck and a marked-up Priority1 quote
 * - beyond the fleet: Priority1 only
 */
export async function calculateFulfillmentOptions(
  destZip: string,
  distanceMiles: number,
  skid: FreightSkid,
  accessorials: readonly Priority1AccessorialCode[] = RESIDENTIAL_DELIVERY,
): Promise<FulfillmentPlan> {
  if (!Number.isFinite(distanceMiles) || distanceMiles < 0) {
    throw new FreightRatingError("distanceMiles must be zero or greater");
  }

  const settings = await getLogisticsSettings();
  const destinationZip = destZip.trim();
  const options: FulfillmentOption[] = [];

  if (distanceMiles <= settings.fleetMaxRadiusMiles) {
    const priceUsd = fleetCustomerTotal(
      requireFleetTariff(settings),
      distanceMiles,
      shipmentWeightLb(skid),
    );
    options.push({
      method: "INTERNAL_FLEET_CURBSIDE",
      priceUsd,
      currency: "USD",
      summary: `CC Patio Fleet · Standard Curbside Delivery`,
    });
    options.push({
      method: "INTERNAL_FLEET_WHITE_GLOVE",
      priceUsd: priceUsd + 250,
      currency: "USD",
      summary: `CC Patio Fleet · Full White Glove Delivery`,
    });
    options.push({
      method: "INTERNAL_FLEET_FLAT_RATE",
      priceUsd: settings.localWhiteGloveFee,
      currency: "USD",
      summary: `CC Patio Fleet · Admin Flat Rate`,
    });
    options.push(
      await priority1Option(
        destinationZip,
        skid,
        accessorials,
        settings.ltlHandlingMarkupPct,
      ),
    );
  } else {
    options.push(
      await priority1Option(
        destinationZip,
        skid,
        accessorials,
        settings.ltlHandlingMarkupPct,
      ),
    );
  }

  return {
    originZip: CC_PATIO_PICKUP_ZIP,
    destinationZip,
    distanceMiles,
    options,
  };
}

/**
 * Endpoint helper for Master Data Hub: fetches LTL quotes concurrently
 * and returns a structured array of quote objects.
 */
export async function getMultiCarrierQuotes(
  destZip: string,
  skid: FreightSkid,
  accessorials: readonly Priority1AccessorialCode[] = RESIDENTIAL_DELIVERY,
) {
  const [p1Result, fedexResult] = await Promise.allSettled([
    getPriority1Quote(skid, CC_PATIO_PICKUP_ZIP, destZip, accessorials),
    rateFedExCarrier(skid, destZip, 0),
  ]);

  const quotes = [];

  if (p1Result.status === "fulfilled") {
    const p1Rates = p1Result.value.response.rateQuotes ?? [];
    for (const q of p1Rates) {
      quotes.push({
        carrier: q.carrierName || "Priority1",
        rate: q.rateQuoteDetail?.total || 0,
        days: q.transitDays || null,
      });
    }
  } else {
    logError("freight-carrier-failed", p1Result.reason, { carrier: "priority1" });
  }

  if (fedexResult.status === "fulfilled") {
    if (fedexResult.value) {
      quotes.push({
        carrier: fedexResult.value.carrierName,
        rate: fedexResult.value.brokerTotalUsd,
        days: fedexResult.value.transitDays,
      });
    }
  } else {
    logError("freight-carrier-failed", fedexResult.reason, { carrier: "fedex_freight" });
  }

  return quotes;
}


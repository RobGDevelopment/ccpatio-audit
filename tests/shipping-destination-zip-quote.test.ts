/**
 * Destination ZIP quote path — any valid US ZIP (incl. new/non-default) must
 * return shipping rates for single-item, multi-item, and add-on carts.
 */
import { describe, expect, it, vi } from "vitest";
import {
  resolveFedExPostalPlace,
  resolveFedExPostalPlaceSync,
} from "@/lib/freight/fedex-freight";
import {
  IRONWOOD_ACCENTS_ADDON_SKU,
  SLIDE_TABLE_UPGRADE_ADDON_SKU,
} from "@/server/ecommerce/storefront-addons";
import {
  RATE_ID_FEDEX_LTL,
  RATE_ID_PICKUP_SCOTTSDALE,
  RATE_ID_WILLCALL_FACTORY_PHOENIX,
  buildWooCheckoutQuote,
  computeFallbackLtlRate,
  isCompleteUsZip5,
  normalizeDestinationZip,
  parseQuoteRequest,
  type CatalogDimRow,
} from "@/server/shipping/woo-checkout-quote";
import { CCPATIO_HUB_SHIPPING_PHP } from "@/server/shipping/woo-shipping-plugin-zip";

function dim(
  sku: string,
  lengthIn: number,
  widthIn: number,
  heightIn: number,
  weightLb: number,
): CatalogDimRow {
  return {
    globalSku: sku,
    lengthIn,
    widthIn,
    heightIn,
    weightLb,
    shipMode: "ltl",
    ltlClass: "175",
    stackable: true,
  };
}

const identityDeps = (dimMap: Map<string, CatalogDimRow>) => ({
  resolveAliases: async (skus: string[]) => {
    const m = new Map<string, string>();
    for (const s of skus) m.set(s, s);
    return m;
  },
  loadDims: async () => dimMap,
  forceFallback: true as const,
  originZip: "85043",
  allowSolanaBeachPickup: false,
});

describe("normalizeDestinationZip / isCompleteUsZip5", () => {
  it("strips non-digits and ZIP+4 to ZIP5", () => {
    expect(normalizeDestinationZip("10001-2345")).toBe("10001");
    expect(normalizeDestinationZip(" 90210 ")).toBe("90210");
    expect(normalizeDestinationZip("90")).toBe("90");
    expect(isCompleteUsZip5("10001")).toBe(true);
    expect(isCompleteUsZip5("1000")).toBe(false);
  });
});

describe("parseQuoteRequest · destination ZIP", () => {
  it("normalizes ZIP+4 and drops blank city/state strings", () => {
    const parsed = parseQuoteRequest({
      destination: {
        postcode: "78701-1234",
        state: "  ",
        city: "",
        country: "US",
      },
      items: [{ sku: "FIN-SOFA-84", quantity: 1 }],
    });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.data.destination.postcode).toBe("78701");
    expect(parsed.data.destination.state).toBeUndefined();
    expect(parsed.data.destination.city).toBeUndefined();
  });
});

describe("resolveFedExPostalPlace · ZIP is authoritative", () => {
  it("known ZIP table wins over stale checkout city/state", () => {
    const place = resolveFedExPostalPlaceSync({
      zip: "90005",
      label: "Destination",
      city: "Scottsdale",
      state: "AZ",
    });
    expect(place.postalCode).toBe("90005");
    expect(place.city).toBe("LOS ANGELES");
    expect(place.stateOrProvinceCode).toBe("CA");
  });

  it("Zippopotam result wins over stale checkout state (does not prefer args.state)", async () => {
    const doFetch = vi.fn(async () =>
      Response.json({
        places: [
          {
            "place name": "Austin",
            "state abbreviation": "TX",
            state: "Texas",
          },
        ],
      }),
    );
    const place = await resolveFedExPostalPlace(
      {
        zip: "78701",
        label: "Destination",
        // Stale Woo checkout leftovers from a prior Scottsdale quote:
        city: "Scottsdale",
        state: "AZ",
      },
      doFetch,
    );
    expect(doFetch).toHaveBeenCalled();
    expect(place.postalCode).toBe("78701");
    expect(place.city).toBe("AUSTIN");
    expect(place.stateOrProvinceCode).toBe("TX");
  });

  it("falls back to caller city/state when Zippopotam is unavailable", async () => {
    const doFetch = vi.fn(async () => {
      throw new TypeError("fetch failed");
    });
    const place = await resolveFedExPostalPlace(
      {
        zip: "30301",
        label: "Destination",
        city: "Atlanta",
        state: "GA",
      },
      doFetch,
    );
    expect(place.city).toBe("ATLANTA");
    expect(place.stateOrProvinceCode).toBe("GA");
  });
});

describe("buildWooCheckoutQuote · rates across destination ZIPs", () => {
  const sofaDims = new Map<string, CatalogDimRow>([
    ["FIN-SOFA-84", dim("FIN-SOFA-84", 84, 36, 32, 140)],
    ["FIN-OTT-32", dim("FIN-OTT-32", 32, 32, 18, 40)],
  ]);

  it("returns LTL + Factory Will Call only for default AZ ZIP (showrooms retired)", async () => {
    const quote = await buildWooCheckoutQuote(
      {
        destination: { postcode: "85254", state: "AZ", city: "Scottsdale", residential: true },
        items: [{ sku: "FIN-SOFA-84", quantity: 1 }],
      },
      identityDeps(sofaDims),
    );
    expect(quote.ok).toBe(true);
    expect(quote.destination.postcode).toBe("85254");
    expect(quote.rates.map((r) => r.id)).toEqual([
      RATE_ID_FEDEX_LTL,
      RATE_ID_WILLCALL_FACTORY_PHOENIX,
    ]);
    expect(quote.rates.find((r) => r.id === RATE_ID_FEDEX_LTL)!.cost).toBeGreaterThan(0);
  });

  it("returns rates for a new non-default ZIP with no city/state (custom ZIP path)", async () => {
    const quote = await buildWooCheckoutQuote(
      {
        destination: { postcode: "10001", residential: true },
        items: [{ sku: "FIN-SOFA-84", quantity: 1 }],
      },
      identityDeps(sofaDims),
    );
    expect(quote.ok).toBe(true);
    expect(quote.destination.postcode).toBe("10001");
    expect(quote.rates.length).toBeGreaterThanOrEqual(2);
    expect(quote.rates.find((r) => r.id === RATE_ID_FEDEX_LTL)!.cost).toBeGreaterThan(0);
  });

  it("returns rates when checkout sends stale state with a new ZIP", async () => {
    // Woo AJAX: postcode updated to NY, state still AZ from prior address.
    const quote = await buildWooCheckoutQuote(
      {
        destination: {
          postcode: "10001",
          state: "AZ",
          city: "Scottsdale",
          residential: true,
        },
        items: [{ sku: "FIN-SOFA-84", quantity: 1 }],
      },
      identityDeps(sofaDims),
    );
    expect(quote.ok).toBe(true);
    expect(quote.rates.find((r) => r.id === RATE_ID_FEDEX_LTL)!.cost).toBeGreaterThan(0);
  });

  it("still returns rates for incomplete ZIP (mid-keystroke) via zone fallback", async () => {
    const quote = await buildWooCheckoutQuote(
      {
        destination: { postcode: "1000", residential: true },
        items: [{ sku: "FIN-SOFA-84", quantity: 1 }],
      },
      identityDeps(sofaDims),
    );
    expect(quote.ok).toBe(true);
    const ltl = quote.rates.find((r) => r.id === RATE_ID_FEDEX_LTL)!;
    expect(ltl.rateSource).toBe("fallback_zone_matrix");
    expect(String(ltl.meta.fallbackReason)).toMatch(/Incomplete destination ZIP/i);
    expect(ltl.cost).toBeGreaterThan(0);
  });

  it("multi-item consolidated cart quotes for CA + NY destinations", async () => {
    for (const postcode of ["90005", "10001", "78701"] as const) {
      const quote = await buildWooCheckoutQuote(
        {
          destination: { postcode, residential: true },
          items: [
            { sku: "FIN-SOFA-84", quantity: 1 },
            { sku: "FIN-OTT-32", quantity: 1 },
          ],
        },
        identityDeps(sofaDims),
      );
      expect(quote.ok).toBe(true);
      expect(quote.destination.postcode).toBe(postcode);
      expect(quote.palletSummary.palletCount).toBeGreaterThanOrEqual(1);
      expect(quote.rates.find((r) => r.id === RATE_ID_FEDEX_LTL)!.cost).toBeGreaterThan(0);
    }
  });

  it("furniture + Ironwood + Slide Table add-ons quote across ZIPs (0 phantom pallets)", async () => {
    const quote = await buildWooCheckoutQuote(
      {
        destination: { postcode: "60601", residential: true },
        items: [
          { sku: "FIN-SOFA-84", quantity: 1 },
          { sku: IRONWOOD_ACCENTS_ADDON_SKU, quantity: 1 },
          { sku: SLIDE_TABLE_UPGRADE_ADDON_SKU, quantity: 1 },
        ],
      },
      identityDeps(sofaDims),
    );
    expect(quote.ok).toBe(true);
    expect(quote.palletSummary.palletCount).toBe(1);
    expect(quote.palletSummary.parcelItemCount).toBe(2);
    const ltl = quote.rates.find((r) => r.id === RATE_ID_FEDEX_LTL)!;
    expect(ltl.cost).toBeGreaterThan(0);
    const expected = computeFallbackLtlRate({
      state: undefined,
      palletCount: quote.palletSummary.palletCount,
      totalWeightLbs: quote.palletSummary.totalWeightLbs,
    });
    expect(ltl.cost).toBe(expected.cost);
  });

  it("ZIP-only + injected Zippopotam enriches zone-matrix band (plugin omits city/state)", async () => {
    const doFetch = vi.fn(async () =>
      Response.json({
        places: [
          {
            "place name": "Austin",
            "state abbreviation": "TX",
            state: "Texas",
          },
        ],
      }),
    );
    const quote = await buildWooCheckoutQuote(
      {
        destination: { postcode: "78701", residential: true },
        items: [{ sku: "FIN-SOFA-84", quantity: 1 }],
      },
      {
        ...identityDeps(sofaDims),
        fedex: { fetch: doFetch },
      },
    );
    expect(quote.ok).toBe(true);
    expect(doFetch).toHaveBeenCalled();
    const ltl = quote.rates.find((r) => r.id === RATE_ID_FEDEX_LTL)!;
    expect(ltl.rateSource).toBe("fallback_zone_matrix");
    const expected = computeFallbackLtlRate({
      state: "TX",
      palletCount: quote.palletSummary.palletCount,
      totalWeightLbs: quote.palletSummary.totalWeightLbs,
    });
    expect(ltl.cost).toBe(expected.cost);
  });

  it("ZIP-only still returns rates when Zippopotam is unavailable (band-4 default)", async () => {
    const doFetch = vi.fn(async () => {
      throw new TypeError("fetch failed");
    });
    const quote = await buildWooCheckoutQuote(
      {
        destination: { postcode: "30301", residential: true },
        items: [{ sku: "FIN-SOFA-84", quantity: 1 }],
      },
      {
        ...identityDeps(sofaDims),
        fedex: { fetch: doFetch },
      },
    );
    expect(quote.ok).toBe(true);
    const ltl = quote.rates.find((r) => r.id === RATE_ID_FEDEX_LTL)!;
    expect(ltl.cost).toBeGreaterThan(0);
    expect(quote.rates.map((r) => r.id)).toContain(RATE_ID_WILLCALL_FACTORY_PHOENIX);
    expect(quote.rates.map((r) => r.id)).not.toContain(RATE_ID_PICKUP_SCOTTSDALE);
  });
});

describe("WP plugin · destination ZIP5 gate", () => {
  it("normalizes postcode to ZIP5 and skips Hub until 5 digits", () => {
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("strlen( $zip5 ) < 5");
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("Do NOT forward Woo city/state");
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("'postcode'    => $zip5");
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("$raw_postcode");
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("preg_replace");
  });
});

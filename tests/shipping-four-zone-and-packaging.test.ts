/**
 * Wave 3A (PR #10) — Mia-locked 4-Zone freight router, Packet 1.1/1.2 packaging
 * + NMFC solver, Packet 1.3 fallback / HTTP-200 refusal, QBO cover staging.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildFedExRateRequest,
  parseFedExRateResponse,
  resetFedExTokenCache,
} from "@/lib/freight/fedex-freight";
import {
  FALLBACK_EXTREME_LENGTH_96_USD,
  RATE_ID_FEDEX_LTL,
  RATE_ID_WHITE_GLOVE_PHX_METRO,
  RATE_ID_WHITE_GLOVE_REGIONAL,
  RATE_ID_WILLCALL_FACTORY_PHOENIX,
  RATE_LABEL_FEDEX_LTL,
  RATE_LABEL_LTL_ESTIMATED,
  buildWooCheckoutQuote,
  computeZone3FallbackLtlRate,
  parseQuoteRequest,
  type CatalogDimRow,
  type QuoteCatalogDeps,
  type QuoteRequestBody,
  type ShippingQuoteResult,
} from "@/server/shipping/woo-checkout-quote";
import {
  OVERSIZED_120_NET_DIM_IN,
  computeZone1WhiteGloveTier,
  lookupHighwayMilesFrom85040,
  routeFreightZone,
} from "@/server/shipping/zone-router";
import {
  DEKTON_SIDEARM_LB_PER_ARM,
  classifyPackagingArchetype,
  crateStoneTable,
  maxChairsPerStack,
  normalizeParentShellSku,
  packHandlingUnits,
  resolveNmfcClass,
  resolveProfileLtlClass,
  stripParentShellSkus,
  type PackagingInputUnit,
} from "@/server/shipping/packaging-solver";
import {
  PROTECTIVE_COVER_CHOICE_LABEL,
  classifyListingCoverKind,
  parseWeatherproofCoverName,
  planProtectiveCoverStaging,
  stageCoverOnAssignedAddons,
} from "@/server/ecommerce/protective-cover-staging";

const TABLE_120: CatalogDimRow = {
  globalSku: "FIN-OCN-DIN-TAB-120X56",
  lengthIn: 120,
  widthIn: 56,
  heightIn: 30,
  weightLb: 587,
  shipMode: "ltl",
  ltlClass: "175",
};
const TABLE_98: CatalogDimRow = {
  globalSku: "FIN-OCN-DIN-TAB-98X42",
  lengthIn: 98,
  widthIn: 42,
  heightIn: 30,
  weightLb: 390,
  shipMode: "ltl",
  ltlClass: "175",
};
const DINING_CHAIR: CatalogDimRow = {
  globalSku: "FIN-OCN-DIN-CHA-19X23",
  lengthIn: 19,
  widthIn: 23,
  heightIn: 33,
  weightLb: 55.93,
  shipMode: "ltl",
  ltlClass: "250",
};
const FLY_STOOL: CatalogDimRow = {
  globalSku: "FIN-WFT-FLY-BST-18X18-CNT",
  lengthIn: 18,
  widthIn: 18,
  heightIn: 30,
  weightLb: 42,
  shipMode: "ltl",
  ltlClass: "250",
};

function deps(rows: CatalogDimRow[], extra: Partial<QuoteCatalogDeps> = {}): QuoteCatalogDeps {
  const map = new Map(rows.map((r) => [r.globalSku, r]));
  return {
    resolveAliases: async (skus) => new Map(skus.map((s) => [s, s])),
    loadDims: async () => map,
    forceFallback: true,
    l2Cache: null,
    ...extra,
  };
}

function quote(
  postcode: string,
  items: QuoteRequestBody["items"],
  d: QuoteCatalogDeps,
  extra: Partial<QuoteRequestBody["destination"]> = {},
): Promise<ShippingQuoteResult> {
  return buildWooCheckoutQuote({ destination: { country: "US", postcode, ...extra }, items }, d);
}

const FEDEX_ENV = {
  FEDEX_CLIENT_ID: "cid-wave3a",
  FEDEX_CLIENT_SECRET: "csec-wave3a",
  FEDEX_FREIGHT_ACCOUNT_NUMBER: "acct123",
  FEDEX_FREIGHT_API_BASE: "https://api.ltl.tech",
  FEDEX_FREIGHT_ENV: "production",
};

function fedexFetch(rateResponse: () => Response) {
  const bodies: unknown[] = [];
  const fetchFn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes("token")) {
      return new Response(JSON.stringify({ access_token: "tok", expires_in: 3600 }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    bodies.push(init?.body ? JSON.parse(String(init.body)) : null);
    return rateResponse();
  });
  return { fetchFn, bodies };
}

beforeEach(() => {
  resetFedExTokenCache();
});

describe("zone-router · strict Step 0 → 5 precedence", () => {
  it("Catalina 90704 → Zone 4 hard-hold (never SoCal $3/mi), while 90703 Cerritos stays Zone 2", async () => {
    const decision = routeFreightZone({
      destination: { postcode: "90704" },
      maxNetDimIn: 30,
      preCouponSubtotalUsd: 5000,
    });
    expect(decision).toMatchObject({ zone: "ZONE_4_HOLD", step: 0, holdCode: "CONCIERGE_UNSERVICEABLE_ZIP" });
    expect(routeFreightZone({ destination: { postcode: "90703" }, maxNetDimIn: 30, preCouponSubtotalUsd: 5000 }).zone).toBe(
      "ZONE_2_SOCAL",
    );

    const q = await quote("90704", [{ sku: DINING_CHAIR.globalSku, quantity: 1 }], deps([DINING_CHAIR]));
    expect(q.rates).toEqual([]);
    expect(q.holdCode).toBe("CONCIERGE_UNSERVICEABLE_ZIP");
    expect(q.customerMessage).toMatch(/White-Glove Freight Quote Required/);
    expect(q.freightZone).toBe("ZONE_4_HOLD");
  });

  it("Step 0 denylist: PO Box / APO / HI / AK / PR / non-US all hard-hold with rates []", () => {
    const route = (destination: Parameters<typeof routeFreightZone>[0]["destination"]) =>
      routeFreightZone({ destination, maxNetDimIn: 30, preCouponSubtotalUsd: 1000 });
    expect(route({ postcode: "85251", address_1: "PO Box 12" })).toMatchObject({ holdReason: "po_box_not_supported" });
    expect(route({ postcode: "92075", address_2: "P.O. Box 5" })).toMatchObject({ zone: "ZONE_4_HOLD" });
    expect(route({ postcode: "96205", address_1: "Unit 1 APO AP" })).toMatchObject({ holdReason: "military_apo_fpo_dpo" });
    expect(route({ postcode: "09021" })).toMatchObject({ holdReason: "military_apo_fpo_dpo" });
    expect(route({ postcode: "96815" })).toMatchObject({ holdReason: "non_contiguous_us" });
    expect(route({ postcode: "99501" })).toMatchObject({ holdReason: "non_contiguous_us" });
    expect(route({ postcode: "00901" })).toMatchObject({ holdReason: "non_contiguous_us" });
    expect(route({ postcode: "02554" })).toMatchObject({ holdReason: "island_ferry_zip" });
    expect(route({ country: "CA", postcode: "M5V2T6" })).toMatchObject({ holdReason: "non_us_destination" });
  });

  it("Zone 1 metro membership: 850/852/853 minus desert outliers, plus Pinal metro ZIP5s", () => {
    const zoneOf = (postcode: string) =>
      routeFreightZone({ destination: { postcode }, maxNetDimIn: 30, preCouponSubtotalUsd: 1000 }).zone;
    expect(zoneOf("85255")).toBe("ZONE_1_PHX");
    expect(zoneOf("85043")).toBe("ZONE_1_PHX");
    expect(zoneOf("85140")).toBe("ZONE_1_PHX"); // San Tan Valley (Pinal)
    expect(zoneOf("85364")).toBe("ZONE_2_AZ"); // Yuma outlier
    expect(zoneOf("85701")).toBe("ZONE_2_AZ"); // Tucson
    expect(zoneOf("86040")).toBe("ZONE_3_LTL"); // Page > 220 mi
  });

  it("Zone 1 tiers on PRE-coupon subtotal with exact cent boundaries", () => {
    expect(computeZone1WhiteGloveTier(20_000).costUsd).toBe(250);
    expect(computeZone1WhiteGloveTier(20_000.01).costUsd).toBe(500);
    expect(computeZone1WhiteGloveTier(50_000).costUsd).toBe(500);
    expect(computeZone1WhiteGloveTier(50_000.01).costUsd).toBe(750);
    expect(computeZone1WhiteGloveTier(80_000).costUsd).toBe(750);
    expect(computeZone1WhiteGloveTier(80_000.01).costUsd).toBe(1200);
  });

  it("Zone 2 mileage: SoCal edges, Eastern Sierra / Central Valley exclusions, AZ corridor floor", () => {
    const route = (postcode: string) =>
      routeFreightZone({ destination: { postcode }, maxNetDimIn: 120, preCouponSubtotalUsd: 9000 });
    expect(route("92075")).toMatchObject({ zone: "ZONE_2_SOCAL", oneWayMiles: 356, whiteGloveUsd: 1068 });
    expect(route("93534")).toMatchObject({ zone: "ZONE_2_SOCAL", whiteGloveUsd: 1164 }); // Lancaster
    expect(route("93401")).toMatchObject({ zone: "ZONE_2_SOCAL", whiteGloveUsd: 1575 }); // SLO 934xx
    expect(route("93546").zone).toBe("ZONE_4_HOLD"); // Mammoth → Zone 3 → 120" hold
    expect(route("93301").zone).toBe("ZONE_4_HOLD"); // Bakersfield 933 → Zone 3 → 120" hold
    expect(route("93701").zone).toBe("ZONE_4_HOLD"); // Fresno 936+
    expect(route("85701")).toMatchObject({ zone: "ZONE_2_AZ", whiteGloveUsd: 342 });
    expect(route("85122")).toMatchObject({ zone: "ZONE_2_AZ", whiteGloveUsd: 275 }); // Casa Grande 52 mi → $275 floor
    expect(lookupHighwayMilesFrom85040("92225")).toBe(152); // Blythe override
  });
});

describe("buildWooCheckoutQuote · Wave 3A acceptance scenarios", () => {
  it("Scottsdale 85255 · 120\" table · $22k pre-coupon / $19k post-coupon → Zone 1 $500 (120\" allowed)", async () => {
    const q = await quote(
      "85255",
      [{ sku: TABLE_120.globalSku, quantity: 1, line_subtotal: 22_000, line_total: 19_000 }],
      deps([TABLE_120]),
    );
    expect(q.holdCode).toBeUndefined();
    expect(q.freightZone).toBe("ZONE_1_PHX");
    const wg = q.rates.find((r) => r.id === RATE_ID_WHITE_GLOVE_PHX_METRO)!;
    expect(wg.cost).toBe(500);
    expect(wg.taxable).toBe(true);
    expect(wg.meta.subtotalSource).toBe("line_subtotal");
    expect(q.rates.map((r) => r.id)).toEqual([RATE_ID_WHITE_GLOVE_PHX_METRO, RATE_ID_WILLCALL_FACTORY_PHOENIX]);
    expect(q.integrity.quoteVerified).toBe(true);
  });

  it("Zone 1 tier falls back to Hub catalog unit price × qty when Woo omits line subtotals", async () => {
    const q = await quote(
      "85255",
      [{ sku: TABLE_120.globalSku, quantity: 4 }],
      deps([TABLE_120], { loadUnitPrices: async () => new Map([[TABLE_120.globalSku, 21_000]]) }),
    );
    expect(q.rates[0]).toMatchObject({ id: RATE_ID_WHITE_GLOVE_PHX_METRO, cost: 1200 });
    expect(q.rates[0]!.meta.subtotalSource).toBe("catalog_price");
  });

  it("Wave 3A acceptance matrix: exact Mia-locked ZIP / address cases", async () => {
    const chair = { sku: DINING_CHAIR.globalSku, quantity: 1 };
    const table = { sku: TABLE_120.globalSku, quantity: 1 };

    const catalina = await quote("90704", [chair], deps([DINING_CHAIR]));
    expect(catalina).toMatchObject({ rates: [], freightZone: "ZONE_4_HOLD" });

    const poBox = await quote("85255", [chair], deps([DINING_CHAIR]), { address_1: "PO Box 442" });
    expect(poBox).toMatchObject({ rates: [], freightZone: "ZONE_4_HOLD", ltlBlockedReason: "po_box_not_supported" });

    const tucson = await quote("85718", [{ ...table, line_subtotal: 9_000 }], deps([TABLE_120]));
    expect(tucson.freightZone).toBe("ZONE_2_AZ");
    expect(tucson.rates[0]).toMatchObject({ id: RATE_ID_WHITE_GLOVE_REGIONAL, cost: 342 });
    expect(tucson.rates[0]!.meta).toMatchObject({ usdPerMile: 3, oneWayMiles: 114 });

    const solana = await quote("92075", [{ ...table, line_subtotal: 8_500 }], deps([TABLE_120]));
    expect(solana.freightZone).toBe("ZONE_2_SOCAL");
    expect(solana.rates.map((r) => r.id)).toEqual([RATE_ID_WHITE_GLOVE_REGIONAL, RATE_ID_WILLCALL_FACTORY_PHOENIX]);
    expect(solana.rates[0]!.cost).toBe(1068);

    for (const postcode of ["93301", "93514"]) {
      const q = await quote(postcode, [chair], deps([DINING_CHAIR]));
      expect(q.freightZone).toBe("ZONE_3_LTL");
      expect(q.rates.map((r) => r.id)).toEqual([RATE_ID_FEDEX_LTL, RATE_ID_WILLCALL_FACTORY_PHOENIX]);
      expect(q.rates[0]!.cost).toBeGreaterThan(0);
    }

    const ny = await quote("10013", [table], deps([TABLE_120]));
    expect(ny).toMatchObject({ rates: [], holdCode: "CONCIERGE_OVERSIZED_120" });
  });

  it("Solana Beach 92075 · 120\" table → Zone 2 White Glove $1,068 (no LTL option ≥ 96\")", async () => {
    const q = await quote("92075", [{ sku: TABLE_120.globalSku, quantity: 1, line_subtotal: 14_000 }], deps([TABLE_120]));
    expect(q.freightZone).toBe("ZONE_2_SOCAL");
    expect(q.rates.map((r) => r.id)).toEqual([RATE_ID_WHITE_GLOVE_REGIONAL, RATE_ID_WILLCALL_FACTORY_PHOENIX]);
    expect(q.rates[0]).toMatchObject({ cost: 1068, rateSource: "white_glove_zone_matrix" });
    expect(q.rates[0]!.meta.oneWayMiles).toBe(356);
  });

  it("Solana Beach 92075 · single $900 stool → dual White Glove $1,068 + curbside LTL", async () => {
    const q = await quote("92075", [{ sku: FLY_STOOL.globalSku, quantity: 1, line_subtotal: 900 }], deps([FLY_STOOL]));
    const ids = q.rates.map((r) => r.id);
    expect(ids).toEqual([RATE_ID_WHITE_GLOVE_REGIONAL, RATE_ID_FEDEX_LTL, RATE_ID_WILLCALL_FACTORY_PHOENIX]);
    expect(q.rates[0]!.cost).toBe(1068);
    const ltl = q.rates[1]!;
    expect(ltl.cost).toBeGreaterThan(0);
    expect(ltl.cost).toBeLessThan(1068);
    expect(ltl.label).toBe(RATE_LABEL_LTL_ESTIMATED);
  });

  it("NY 10013 · 120\" table → Zone 4 CONCIERGE_OVERSIZED_120 with rates [] (no $275 buffer, no Will Call)", async () => {
    const q = await quote("10013", [{ sku: TABLE_120.globalSku, quantity: 1 }], deps([TABLE_120]));
    expect(q.rates).toEqual([]);
    expect(q.holdCode).toBe("CONCIERGE_OVERSIZED_120");
    expect(q.ltlBlockedReason).toBe("oversized_120");
    expect(q.customerMessage).toContain('120"');
    expect(OVERSIZED_120_NET_DIM_IN).toBe(114);
  });

  it("NY 10013 · 8 chairs + 98\" table → ≤ 2 handling units with Packet 1.3 extreme-length fallback", async () => {
    const q = await quote(
      "10013",
      [
        { sku: DINING_CHAIR.globalSku, quantity: 8 },
        { sku: TABLE_98.globalSku, quantity: 1 },
      ],
      deps([DINING_CHAIR, TABLE_98]),
    );
    expect(q.freightZone).toBe("ZONE_3_LTL");
    expect(q.palletSummary.palletCount).toBeLessThanOrEqual(2);
    const crate = q.palletSummary.pallets.find((p) => p.archetype === "CRATED_STONE_TABLE")!;
    const stack = q.palletSummary.pallets.find((p) => p.archetype === "STACKABLE_SEATING")!;
    expect([crate.lengthIn, crate.widthIn, crate.heightIn]).toEqual([104, 48, 38]);
    expect([stack.lengthIn, stack.widthIn, stack.heightIn]).toEqual([60, 48, 60]);
    expect(stack.skus).toHaveLength(8);
    const ltl = q.rates.find((r) => r.id === RATE_ID_FEDEX_LTL)!;
    const expected = computeZone3FallbackLtlRate({ state: "NY", pallets: q.palletSummary.pallets, residential: true });
    expect(expected.extremeLengthUsd).toBe(FALLBACK_EXTREME_LENGTH_96_USD);
    expect(ltl.cost).toBe(expected.cost);
    expect(ltl.label).toBe(RATE_LABEL_LTL_ESTIMATED);
    expect(ltl.meta.quoteVerified).toBe(false);
  });

  it("FedEx HTTP 200 + carrier ERROR body → Zone 4 CONCIERGE_UNSERVICEABLE_ZIP, rates []", async () => {
    const { fetchFn, bodies } = fedexFetch(
      () =>
        new Response(
          JSON.stringify({
            output: {
              alerts: [{ code: "DESTINATION.POSTALCODE.UNSERVICEABLE", alertType: "ERROR", message: "x" }],
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
    );
    const q = await quote(
      "60601",
      [{ sku: DINING_CHAIR.globalSku, quantity: 2 }],
      deps([DINING_CHAIR], {
        forceFallback: false,
        fedex: { fetch: fetchFn as unknown as typeof fetch, env: FEDEX_ENV },
      }),
    );
    expect(q.rates).toEqual([]);
    expect(q.holdCode).toBe("CONCIERGE_UNSERVICEABLE_ZIP");
    expect(q.ltlBlockedReason).toBe("carrier_unserviceable");
    expect(q.fallbackReason).toMatch(/Carrier refused/);
    const sent = bodies[0] as { freightRequestedShipment: { freightShipmentSpecialServices: { specialServiceTypes: string[] } } };
    expect(sent.freightRequestedShipment.freightShipmentSpecialServices.specialServiceTypes).toEqual([
      "RESIDENTIAL_DELIVERY",
      "LIFTGATE_DELIVERY",
      "CALL_BEFORE_DELIVERY",
    ]);
  });

  it("FedEx 503 → deterministic fallback with distinct estimated label (quoteVerified false); live 200 keeps live label", async () => {
    const down = fedexFetch(() => new Response("{}", { status: 503 }));
    const q = await quote(
      "60601",
      [{ sku: DINING_CHAIR.globalSku, quantity: 2 }],
      deps([DINING_CHAIR], { forceFallback: false, fedex: { fetch: down.fetchFn as unknown as typeof fetch, env: FEDEX_ENV } }),
    );
    const ltl = q.rates.find((r) => r.id === RATE_ID_FEDEX_LTL)!;
    expect(ltl.rateSource).toBe("fallback_zone_matrix");
    expect(ltl.label).toBe(RATE_LABEL_LTL_ESTIMATED);
    expect(q.integrity.quoteVerified).toBe(false);
    expect(q.holdCode).toBeUndefined();

    resetFedExTokenCache();
    const up = fedexFetch(
      () =>
        new Response(
          JSON.stringify({
            output: {
              rateReplyDetails: [{ serviceType: "FEDEX_FREIGHT_ECONOMY", ratedShipmentDetails: [{ totalNetCharge: 412.5 }] }],
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
    );
    const live = await quote(
      "60601",
      [{ sku: DINING_CHAIR.globalSku, quantity: 2 }],
      deps([DINING_CHAIR], { forceFallback: false, fedex: { fetch: up.fetchFn as unknown as typeof fetch, env: FEDEX_ENV } }),
    );
    const liveLtl = live.rates.find((r) => r.id === RATE_ID_FEDEX_LTL)!;
    expect(liveLtl).toMatchObject({ label: RATE_LABEL_FEDEX_LTL, cost: 412.5, rateSource: "fedex_ltl_live" });
  });

  it("-PARENT shell SKUs are rated as their anchor with a structured warning", async () => {
    const q = await quote("10013", [{ sku: `${DINING_CHAIR.globalSku}-PARENT`, quantity: 1 }], deps([DINING_CHAIR]));
    expect(q.packagingWarnings?.[0]).toMatchObject({ code: "PARENT_SHELL_SKU_STRIPPED" });
    expect(q.palletSummary.usedFallbackDims).toBe(false);
    expect(parseQuoteRequest({ destination: { postcode: "85255" }, items: [{ sku: "X", quantity: 1, line_subtotal: 10 }], preCouponSubtotal: 25 })).toMatchObject({
      ok: true,
      data: { preCouponSubtotal: 25, items: [{ line_subtotal: 10 }] },
    });
  });
});

describe("packaging-solver · Packet 1.1 / 1.2", () => {
  const unit = (row: CatalogDimRow, extra: Partial<PackagingInputUnit> = {}): PackagingInputUnit => ({
    sku: row.globalSku,
    canonicalSku: row.globalSku,
    lengthIn: row.lengthIn ?? 0,
    widthIn: row.widthIn ?? 0,
    heightIn: row.heightIn ?? 0,
    weightLb: row.weightLb ?? 0,
    shipMode: "ltl",
    ...extra,
  });

  it("reproduces the 120\" × 56\" Dekton calibration: 126×62×38 crate, 172 lb tare, 759 lb, 4.42 pcf → class 175", () => {
    const crate = crateStoneTable(unit(TABLE_120));
    expect(crate.dims).toEqual({ lengthIn: 126, widthIn: 62, heightIn: 38 });
    expect(crate.tareLb).toBe(172);
    const [hu] = packHandlingUnits([unit(TABLE_120)]).handlingUnits;
    expect(hu).toMatchObject({ totalWeightLb: 759, pcf: 4.42, freightClass: "175", oversized: true });
  });

  it("NMFC density bands with commodity floors (stone 85, welded seating 150)", () => {
    expect(resolveNmfcClass(1600, 48, 48, 48, "KD_UMBRELLA_BASE").nmfcClass).toBe("70");
    expect(resolveNmfcClass(1600, 48, 48, 48, "STONE_TOP_TABLE").nmfcClass).toBe("85");
    expect(resolveNmfcClass(1600, 48, 48, 48, "SU_WELDED_ALUMINUM").nmfcClass).toBe("150");
    expect(resolveNmfcClass(100, 48, 48, 48, "SU_WELDED_ALUMINUM")).toMatchObject({ nmfcClass: "250", sub2PcfWarning: true });
  });

  it("stacks ≤ 4 chairs per stack / ≤ 8 per 60×48 pallet under the 84\" cap", () => {
    expect(maxChairsPerStack(33)).toBe(4);
    const chairs = Array.from({ length: 9 }, () => unit(DINING_CHAIR));
    const { handlingUnits } = packHandlingUnits(chairs);
    expect(handlingUnits).toHaveLength(2);
    expect(handlingUnits[0]!.skus).toHaveLength(8);
    expect(Math.max(...handlingUnits.map((h) => h.heightIn))).toBeLessThanOrEqual(84);
  });

  it("archetypes from real Hub SKU grammar", () => {
    const a = (canonicalSku: string, lengthIn = 34, widthIn = 34) =>
      classifyPackagingArchetype({ canonicalSku, shipMode: "ltl", lengthIn, widthIn, weightLb: 50 });
    expect(a("FIN-DAI-BAR-TAB-42X120", 124, 46)).toBe("CRATED_STONE_TABLE");
    expect(a("FIN-TAY-BST-19X23-BAR", 27, 23)).toBe("STACKABLE_SEATING");
    expect(a("FIN-BRV-SWV-CHA-34X34")).toBe("DEEP_SEATING_CLUB");
    expect(a("FIN-OCN-SWV-CHA-34X38", 42, 38)).toBe("OVERSIZED_FRAME_BOOTH");
    expect(a("FIN-BRV-SOF-96X34", 96, 34)).toBe("OVERSIZED_FRAME_BOOTH");
    expect(a("FIN-KIN-MIS-HEATER", 28, 14)).toBe("BOXED_3P_ACCESSORY");
    expect(a("ADD-PRO-COV", 18, 14)).toBe("PARCEL_ACCESSORY");
  });

  it("+9 lb per arm Dekton sidearm delta rides on the seating unit (0 extra handling units)", () => {
    const sofa = unit({ ...TABLE_98, globalSku: "FIN-BRV-SOF-96X34", lengthIn: 96, widthIn: 34, heightIn: 31, weightLb: 124.71 });
    const arm: PackagingInputUnit = { ...unit(FLY_STOOL), sku: "FIN-ESY-MIS-DKT-SIDEARM", canonicalSku: "FIN-ESY-MIS-DKT-SIDEARM", shipMode: "parcel", weightLb: 10 };
    const base = packHandlingUnits([sofa]).handlingUnits[0]!;
    const withArm = packHandlingUnits([sofa, arm]).handlingUnits;
    expect(withArm).toHaveLength(1);
    expect(withArm[0]!.contentWeightLb).toBeCloseTo(base.contentWeightLb + 2 * DEKTON_SIDEARM_LB_PER_ARM, 1);
  });

  it("≤ 5 lb / 0 lb sanitizer: co-load floor 2 lb, standalone carton ≥ 12 lb 24×20×12, ADD-QDR-COR inert", () => {
    const pillow: PackagingInputUnit = { sku: "FIN-LMB-MIS-12X22", canonicalSku: "FIN-LMB-MIS-12X22", lengthIn: 22, widthIn: 12, heightIn: 6, weightLb: 1, shipMode: "parcel" };
    const foam: PackagingInputUnit = { sku: "ADD-QDR-COR", canonicalSku: "ADD-QDR-COR", lengthIn: 0, widthIn: 0, heightIn: 0, weightLb: 0, shipMode: "not_shipped" };
    const alone = packHandlingUnits([pillow, foam]);
    expect(alone.handlingUnits).toHaveLength(1);
    expect(alone.handlingUnits[0]).toMatchObject({ lengthIn: 24, widthIn: 20, heightIn: 12, totalWeightLb: 12 });
    expect(alone.warnings.some((w) => w.code === "LIGHT_PROFILE_SANITIZED")).toBe(true);
    const coLoaded = packHandlingUnits([unit(DINING_CHAIR), pillow]).handlingUnits;
    expect(coLoaded).toHaveLength(1);
    expect(coLoaded[0]!.contentWeightLb).toBeCloseTo(55.93 + 2, 1);
    expect(resolveProfileLtlClass({ globalSku: "ADD-QDR-COR", lengthIn: 0, widthIn: 0, heightIn: 0, weightLb: 0, shipMode: "not_shipped" }).ltlClass).toBe("100");
  });

  it("-PARENT shells: catalog rows rejected, cart lines normalized", () => {
    const { kept, warnings } = stripParentShellSkus([{ sku: "FIN-MLN-OTT-PARENT" }, { sku: "FIN-MLN-OTT-22X60" }]);
    expect(kept).toEqual([{ sku: "FIN-MLN-OTT-22X60" }]);
    expect(warnings[0]!.code).toBe("PARENT_SHELL_SKU_STRIPPED");
    expect(normalizeParentShellSku("FIN-BRK-SOF-96X34-PARENT").sku).toBe("FIN-BRK-SOF-96X34");
  });
});

describe("#626 storefront quote matrix (staging Woo parents + variations × Hub ship profiles)", () => {
  type Row = {
    wooId: number;
    parentId: number | null;
    type: "simple" | "variable" | "variation";
    sku: string;
    price: number | null;
    profile: (CatalogDimRow & { ltlClass: string | null }) | null;
  };
  const fixture = JSON.parse(
    readFileSync(path.join(__dirname, "fixtures", "woo-626-quote-matrix.json"), "utf8"),
  ) as { rows: Row[] };
  const purchasable = fixture.rows.filter((r) => r.type !== "variable");
  const parents = fixture.rows.filter((r) => r.type === "variable");

  it("covers ≥ 54 parents + variations with 0 missing ltl_class on purchasable SKUs", () => {
    expect(fixture.rows.length).toBeGreaterThanOrEqual(54);
    expect(purchasable.filter((r) => !r.profile?.ltlClass).map((r) => r.sku)).toEqual([]);
    // Variable parents never ship themselves; each must expose ≥ 1 classed variation.
    const parentsWithoutClassedVariation = parents
      .filter(
        (p) =>
          !fixture.rows.some(
            (r) => r.type === "variation" && r.parentId === p.wooId && r.profile?.ltlClass,
          ),
      )
      .map((p) => p.sku);
    expect(parentsWithoutClassedVariation).toEqual([]);
  });

  it("quotes every purchasable SKU across Zone 1 / 2 / 3: 0 $0 freight, 0 NaN", async () => {
    const dims = purchasable.map((r) => ({ ...r.profile!, globalSku: r.sku.toUpperCase() }));
    const d = deps(dims);
    const zeroOrNaN: string[] = [];
    for (const row of purchasable) {
      for (const postcode of ["85255", "92075", "10013"]) {
        const q = await quote(postcode, [{ sku: row.sku, quantity: 1, ...(row.price ? { line_subtotal: row.price } : {}) }], d);
        if (q.rates.length === 0) {
          if (!q.holdCode) zeroOrNaN.push(`${row.sku}@${postcode}:empty-without-hold`);
          continue;
        }
        for (const rate of q.rates) {
          if (!Number.isFinite(rate.cost)) zeroOrNaN.push(`${row.sku}@${postcode}:${rate.id}:NaN`);
          if (rate.cost === 0 && rate.rateSource !== "factory_will_call" && rate.rateSource !== "not_shipped_included") {
            zeroOrNaN.push(`${row.sku}@${postcode}:${rate.id}:$0`);
          }
        }
        for (const p of q.palletSummary.pallets) {
          if (![p.lengthIn, p.widthIn, p.heightIn, p.totalWeightLb].every(Number.isFinite)) {
            zeroOrNaN.push(`${row.sku}@${postcode}:pallet-NaN`);
          }
        }
      }
    }
    expect(zeroOrNaN).toEqual([]);
  });
});

describe("QBO protective cover staging (enabled:false, Gray/Tan)", () => {
  it("parses typo'd QBO cover names and classifies listings", () => {
    expect(parseWeatherproofCoverName("WEATHERPOOF COVER - BROOKLYN OTTOMAN")).toEqual({ collection: "BROOKLYN", kind: "OTTOMAN" });
    expect(parseWeatherproofCoverName("WEATHERPROOOF COVER - BROOKLYN U-SECTIONAL")).toEqual({ collection: "BROOKLYN", kind: "U-SECTIONAL" });
    expect(parseWeatherproofCoverName("WEATHERPROOF COVER- BARSTOOL")).toEqual({ collection: null, kind: "BARSTOOL" });
    expect(parseWeatherproofCoverName("LIDO UMBRELLA COVER")).toBeNull();
    expect(classifyListingCoverKind({ globalSku: "FIN-BRK-SGL-CHS-38X79", title: "Brooklyn Single Chaise Lounge" })).toEqual({ collection: "BROOKLYN", kind: "SINGLE CHAISE" });
    expect(classifyListingCoverKind({ globalSku: "FIN-BRV-COR-SOF-96X34-LS", title: "Bravada Corner Sofa" })).toBeNull();
    expect(classifyListingCoverKind({ globalSku: "FIN-BRV-DYB-84X84-RND", title: "Bravada Round Daybed" })).toBeNull();
  });

  it("stages only listings already carrying ADD-PRO-COV, never enabled, preserving other add-ons", () => {
    const plan = planProtectiveCoverStaging(
      [
        { id: "a", globalSku: "FIN-BRK-SGL-CHS-38X79", title: "Brooklyn Single Chaise Lounge", hasCoverEntry: true },
        { id: "b", globalSku: "FIN-BRK-SOF-96X34", title: "Brooklyn Sofa", hasCoverEntry: false },
        { id: "c", globalSku: "FIN-OCN-COF-TAB-42X42", title: "Ocean Coffee Table", hasCoverEntry: true },
        { id: "d", globalSku: "FIN-CAB-DYB-84X84", title: "Bravada Cabana Daybed", hasCoverEntry: true },
      ],
      [
        { id: "1010000561", name: "WEATHERPROOF COVER - BROOKLYN SINGLE CHAISE", unitPrice: 307.2, active: true },
        { id: "1010000593", name: "WEATHERPROOF COVER - BROOKLYN SOFA", unitPrice: 318, active: true },
        { id: "1010000564", name: "WEATHERPROOF COVER- BRAVADA DAYBED", unitPrice: 416.4, active: true },
        { id: "788", name: "CANTILEVER UMBRELLA COVER", unitPrice: null, active: true },
      ],
    );
    expect(plan.staged.map((s) => [s.globalSku, s.priceOverride, s.qboItemSku])).toEqual([
      ["FIN-BRK-SGL-CHS-38X79", 307.2, "QBO-ITEM-1010000561"],
    ]);
    expect(plan.matchedWithoutEntry.map((s) => s.globalSku)).toEqual(["FIN-BRK-SOF-96X34"]);
    expect(plan.unmatched.map((u) => u.globalSku)).toEqual(["FIN-OCN-COF-TAB-42X42", "FIN-CAB-DYB-84X84"]);

    const next = stageCoverOnAssignedAddons(
      [
        { addonSku: "FIN-SQB-MIS-17X17", enabled: true, priceOverride: null },
        { addonSku: "ADD-PRO-COV", enabled: false, priceOverride: null },
      ],
      plan.staged[0]!,
    );
    expect(next).toEqual([
      { addonSku: "FIN-SQB-MIS-17X17", enabled: true, priceOverride: null },
      {
        addonSku: "ADD-PRO-COV",
        enabled: false,
        priceOverride: 307.2,
        options: ["Gray", "Tan"],
        requiredChoiceLabel: PROTECTIVE_COVER_CHOICE_LABEL,
        qboItemSku: "QBO-ITEM-1010000561",
      },
    ]);
  });

  it("FedEx payload helpers: refusal codes and special services are explicit", () => {
    expect(() => parseFedExRateResponse({ errors: [{ code: "SERVICE.UNAVAILABLE.ERROR" }] }, 200)).toThrow(
      expect.objectContaining({ code: "CARRIER_REFUSED" }),
    );
    expect(() => parseFedExRateResponse({ output: { rateReplyDetails: [] } }, 200)).toThrow(
      expect.objectContaining({ code: "BAD_RESPONSE" }),
    );
    const body = buildFedExRateRequest(
      {
        originZip: "85043",
        destZip: "10001",
        destCity: "New York",
        destState: "NY",
        specialServices: ["LIFTGATE_DELIVERY"],
        items: [{ weightLb: 100, lengthIn: 48, widthIn: 48, heightIn: 40, freightClass: "250" }],
      },
      { accountNumber: "1", serviceType: "FEDEX_FREIGHT_ECONOMY" },
    ) as { freightRequestedShipment: Record<string, unknown> };
    expect(body.freightRequestedShipment.freightShipmentSpecialServices).toEqual({ specialServiceTypes: ["LIFTGATE_DELIVERY"] });
  });
});

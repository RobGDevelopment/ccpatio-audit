/**
 * Phase A2 — top-addon-migration-to-hub-json
 *
 * Legacy top checkboxes + Optional Add-Ons → Hub `_ccpatio_addons_json`
 * with always-visible upfront prices, exclusive=1, QDR stripped, Club Chair
 * canonical 2-item optional block, cover $170/$185/$235/$375 overrides.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  ARMS_ADDON_SKU,
  CASTERS_ADDON_SKU,
  COVER_PRICE_OVERRIDE_USD,
  DEKTON_SIDE_ARM_ADDON_SKU,
  FLY_TABLE_12X36_ADDON_SKU,
  FLY_TABLE_13X30_ADDON_SKU,
  FLY_TABLE_15X30_ADDON_SKU,
  FLY_TABLE_ADDON_SKU,
  HEADREST_FABRIC_ADDON_SKU,
  IRONWOOD_ACCENTS_ADDON_SKU,
  IRONWOOD_FRAME_UPGRADE_ADDON_SKU,
  ONLINE_PRODUCT_TOP_ADDON_ASSIGNMENTS,
  SMALL_LUMBAR_ADDON_SKU,
  SMALL_LUMBAR_PRICE_USD,
  UMBRELLA_HOLDER_ADDON_SKU,
  WEATHER_PROOF_COVER_ADDON_SKU,
  addonRequiresDektonFinish,
  applyTopAddonMigrationAssignments,
  bravadaClubChairCanonicalAssignments,
  canonicalTopAddonAssignmentsForFamily,
  formatUpfrontAddonPriceLabel,
  isRemovedStorefrontAddon,
  mergeAddonCatalogWithTopMigration,
  normalizeAssignedAddonEntries,
  resolveListingStorefrontAddons,
  serializeAddonsForWooFeed,
  storefrontAddonsHaveUpfrontPrices,
  topAddonMigrationCatalogViews,
} from "@/server/ecommerce/storefront-addons";
import {
  hubShippingPhpHasAddonsExclusiveGuard,
  CCPATIO_HUB_SHIPPING_PHP,
} from "@/server/shipping/woo-shipping-plugin-zip";
import { buildSurgicalWooPayload } from "@/server/woocommerce/woo-catalog-sync";
import {
  ACF_ADDON_DEFAULT_SKUS,
  dedupeLineAddonsPreferringStorefront,
  extractWooLineSpecs,
} from "@/server/woocommerce/line-specs";
import { wooLine, wooOrder } from "./helpers/woo-fakes";

const ROOT = process.cwd();

describe("top-addon-migration · catalog + QDR strip", () => {
  it("registers casters / arms / fly variants / umbrella holder / sidearm / ironwood", () => {
    const skus = topAddonMigrationCatalogViews().map((a) => a.addonSku);
    for (const sku of [
      CASTERS_ADDON_SKU,
      ARMS_ADDON_SKU,
      FLY_TABLE_ADDON_SKU,
      FLY_TABLE_13X30_ADDON_SKU,
      FLY_TABLE_12X36_ADDON_SKU,
      FLY_TABLE_15X30_ADDON_SKU,
      UMBRELLA_HOLDER_ADDON_SKU,
      DEKTON_SIDE_ARM_ADDON_SKU,
      IRONWOOD_ACCENTS_ADDON_SKU,
      WEATHER_PROOF_COVER_ADDON_SKU,
    ]) {
      expect(skus).toContain(sku);
    }
    expect(addonRequiresDektonFinish(FLY_TABLE_15X30_ADDON_SKU)).toBe(true);
    expect(addonRequiresDektonFinish(DEKTON_SIDE_ARM_ADDON_SKU)).toBe(true);
  });

  it("permanently excludes ADD-QDR-COR from normalize + resolve + feed JSON", () => {
    expect(isRemovedStorefrontAddon("ADD-QDR-COR")).toBe(true);
    const normalized = normalizeAssignedAddonEntries([
      { addonSku: "ADD-QDR-COR", enabled: true },
      { addonSku: CASTERS_ADDON_SKU, enabled: true, priceOverride: 200 },
    ]);
    expect(normalized.map((a) => a.addonSku)).toEqual([CASTERS_ADDON_SKU]);
    const catalog = mergeAddonCatalogWithTopMigration([]);
    const resolved = resolveListingStorefrontAddons(
      [
        { addonSku: "ADD-QDR-COR", enabled: true },
        { addonSku: CASTERS_ADDON_SKU, enabled: true, priceOverride: 200 },
      ],
      catalog,
    );
    expect(resolved.map((a) => a.addonSku)).toEqual([CASTERS_ADDON_SKU]);
    expect(JSON.stringify(serializeAddonsForWooFeed(resolved))).not.toContain(
      "ADD-QDR-COR",
    );
  });

  it("keeps soft-deactivated cover rows inactive (operator-owned; no silent ADD-PRO-COV re-inject)", () => {
    const merged = mergeAddonCatalogWithTopMigration([
      {
        addonSku: WEATHER_PROOF_COVER_ADDON_SKU,
        displayName: "Weather-Proof Covers",
        description: "inactive cover",
        priceDelta: 250,
        pricingMode: "flat",
        applicableArchetypes: ["seating"],
        katanaVariantId: null,
        katanaMatchedSku: null,
        katanaMatchedName: null,
        imageUrl: null,
        isActive: false,
        sortOrder: 50,
        updatedAt: "2020-01-01T00:00:00.000Z",
      },
    ]);
    const cover = merged.find((a) => a.addonSku === WEATHER_PROOF_COVER_ADDON_SKU);
    // Existing DB row wins over synthetic migration catalog — soft-deactivate sticks.
    expect(cover?.isActive).toBe(false);
  });
});

describe("top-addon-migration · Online Product assignment matrix", () => {
  it("covers every audited Online Product family key", () => {
    const keys = Object.keys(ONLINE_PRODUCT_TOP_ADDON_ASSIGNMENTS);
    expect(keys.length).toBeGreaterThanOrEqual(27);
    expect(keys).toContain("bravada club chair");
    expect(keys).toContain("bravada daybed");
    expect(keys).toContain("brooklyn double chaise lounge");
    expect(keys).toContain("fly table");
  });

  it("aligns Bravada Club Chair to canonical Hub 2-item optional block + top add-ons", () => {
    const club = bravadaClubChairCanonicalAssignments();
    expect(club.map((a) => a.addonSku)).toEqual([
      DEKTON_SIDE_ARM_ADDON_SKU,
      IRONWOOD_ACCENTS_ADDON_SKU,
      SMALL_LUMBAR_ADDON_SKU,
      WEATHER_PROOF_COVER_ADDON_SKU,
    ]);
    const cover = club.find((a) => a.addonSku === WEATHER_PROOF_COVER_ADDON_SKU);
    const lumbar = club.find((a) => a.addonSku === SMALL_LUMBAR_ADDON_SKU);
    expect(cover?.priceOverride).toBe(COVER_PRICE_OVERRIDE_USD.standard);
    expect(lumbar?.priceOverride).toBe(SMALL_LUMBAR_PRICE_USD);
    expect(club.every((a) => a.addonSku !== "ADD-QDR-COR")).toBe(true);
  });

  it("applies cover overrides $170 / $185 / $235 / $375", () => {
    const cases: Array<[string, number]> = [
      ["bravada swivel chair", COVER_PRICE_OVERRIDE_USD.swivel],
      ["ocean swivel chair", COVER_PRICE_OVERRIDE_USD.swivel],
      ["bravada loveseat", COVER_PRICE_OVERRIDE_USD.standard],
      ["bravada corner chaise", COVER_PRICE_OVERRIDE_USD.corner],
      ["bravada daybed", COVER_PRICE_OVERRIDE_USD.daybed],
      ["fly table", COVER_PRICE_OVERRIDE_USD.standard],
    ];
    for (const [family, usd] of cases) {
      const assigned = canonicalTopAddonAssignmentsForFamily(family)!;
      const cover = assigned.find((a) => a.addonSku === WEATHER_PROOF_COVER_ADDON_SKU);
      expect(cover?.priceOverride, family).toBe(usd);
    }
  });

  it("emits upfront-priced Hub JSON for chaise top add-ons (Arms/Casters/Fly)", () => {
    // Any stored Array (even one that normalizes to empty after the QDR strip) is
    // operator-owned and sticky — the canonical matrix never re-seeds over it.
    expect(
      applyTopAddonMigrationAssignments(
        [{ addonSku: "ADD-QDR-COR", enabled: true }],
        "bravada double chaise lounge",
      ),
    ).toEqual([]);
    expect(applyTopAddonMigrationAssignments([], "bravada double chaise lounge")).toEqual([]);
    // Only null/undefined (never saved) falls back to the canonical matrix.
    const assigned = applyTopAddonMigrationAssignments(
      null,
      "bravada double chaise lounge",
    );
    expect(assigned.map((a) => a.addonSku)).toEqual([
      ARMS_ADDON_SKU,
      CASTERS_ADDON_SKU,
      IRONWOOD_FRAME_UPGRADE_ADDON_SKU,
      HEADREST_FABRIC_ADDON_SKU,
      FLY_TABLE_ADDON_SKU,
    ]);
    const catalog = mergeAddonCatalogWithTopMigration([]);
    const resolved = resolveListingStorefrontAddons(assigned, catalog, {
      globalSku: "FIN-BRV-DBL-CHS-58X79",
    });
    expect(storefrontAddonsHaveUpfrontPrices(resolved)).toBe(true);
    for (const row of resolved) {
      expect(formatUpfrontAddonPriceLabel(row.unitPrice, row.pricingMode)).toMatch(
        /^\(\+\$\d+\.\d{2}/,
      );
    }
    const feed = serializeAddonsForWooFeed(resolved);
    expect(JSON.stringify(feed)).not.toContain("ADD-QDR-COR");
    expect(feed.find((a) => a.addonSku === CASTERS_ADDON_SKU)?.priceDelta).toBe(200);
  });

  it("daybed emits Fly Table 15×30 (Dekton required) + Umbrella Holder + cover $375", () => {
    const assigned = applyTopAddonMigrationAssignments(null, "bravada daybed");
    expect(assigned.map((a) => a.addonSku)).toEqual(
      expect.arrayContaining([
        FLY_TABLE_15X30_ADDON_SKU,
        UMBRELLA_HOLDER_ADDON_SKU,
        WEATHER_PROOF_COVER_ADDON_SKU,
      ]),
    );
    const catalog = mergeAddonCatalogWithTopMigration([]);
    const resolved = resolveListingStorefrontAddons(assigned, catalog);
    const fly = resolved.find((a) => a.addonSku === FLY_TABLE_15X30_ADDON_SKU);
    const cover = resolved.find((a) => a.addonSku === WEATHER_PROOF_COVER_ADDON_SKU);
    expect(fly?.requiresDektonFinish).toBe(true);
    expect(fly?.priceDelta).toBe(500);
    expect(cover?.priceDelta).toBe(375);
  });

  it("unlisted families keep existing assignments after QDR strip", () => {
    const out = applyTopAddonMigrationAssignments(
      [
        { addonSku: "ADD-QDR-COR", enabled: true },
        { addonSku: IRONWOOD_ACCENTS_ADDON_SKU, enabled: true },
      ],
      "custom quote sofa",
    );
    expect(out).toEqual([
      { addonSku: IRONWOOD_ACCENTS_ADDON_SKU, enabled: true, priceOverride: null },
    ]);
  });
});

describe("top-addon-migration · exclusive + surgical sync + plugin", () => {
  it("surgical Hub→Woo payload stamps _ccpatio_addons_exclusive=1 with JSON", () => {
    const addonsJson = JSON.stringify([
      {
        addonSku: IRONWOOD_ACCENTS_ADDON_SKU,
        label: "Ironwood Accents",
        priceDelta: 100,
        unitPrice: 100,
        qty: 1,
        pricingMode: "per_arm",
      },
    ]);
    const payload = buildSurgicalWooPayload(
      {
        sku: "FIN-BRV-CLB-CHA",
        name: "Bravada Club Chair",
        status: "publish",
        productType: "simple",
        storefrontAddonsJson: addonsJson,
        variations: [
          {
            sku: "FIN-BRV-CLB-CHA",
            regularPrice: 2530,
            weightLb: 45,
            lengthIn: 34,
            widthIn: 34,
            heightIn: 31,
          },
        ],
      },
      { weightUnit: "lb", dimensionUnit: "in" },
    );
    const meta = payload.product.meta_data as Array<{ key: string; value: string }>;
    expect(meta.find((m) => m.key === "_ccpatio_addons_json")?.value).toBe(addonsJson);
    expect(meta.find((m) => m.key === "_ccpatio_addons_exclusive")?.value).toBe("1");
  });

  it("plugin exclusive guard + upfront (+$ price) + legacy ACF CSS hide", () => {
    expect(hubShippingPhpHasAddonsExclusiveGuard()).toBe(true);
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("ccpatio_hub_hide_legacy_top_addon_fields_css");
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("'casters'");
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("'ironwood'");
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("'dekton_sidearm'");
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("data-name=");
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("(+$");
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("esc_html( $price_fmt )");
  });

  it("pull feed source applies migration + exclusive meta", () => {
    const src = readFileSync(join(ROOT, "src/server/ecommerce/woo-pull-feed.ts"), "utf8");
    expect(src).toContain("applyTopAddonMigrationAssignments");
    expect(src).toContain("mergeAddonCatalogWithTopMigration");
    expect(src).toContain("_ccpatio_addons_exclusive");
    expect(src).toContain("WOO_ADDONS_EXCLUSIVE_META");
  });
});

describe("top-addon-migration · line-specs dual-read ingress", () => {
  it("maps ironwood_arms / fly_table_15_x_30 legacy ACF keys", () => {
    expect(ACF_ADDON_DEFAULT_SKUS.ironwood_arms).toBe(IRONWOOD_ACCENTS_ADDON_SKU);
    expect(ACF_ADDON_DEFAULT_SKUS.fly_table_15_x_30).toBe(FLY_TABLE_15X30_ADDON_SKU);
  });

  it("prefers Hub _ccpatio_addons_selected_json over legacy ACF for Ironwood/Casters/Fly/Sidearm", () => {
    const { specs } = extractWooLineSpecs(
      wooOrder({
        line_items: [
          wooLine({
            meta_data: [
              { key: "ironwood", value: "1" },
              { key: "casters", value: "1" },
              { key: "fly_tables", value: "1" },
              { key: "dekton_sidearm", value: "1" },
              {
                key: "_ccpatio_addons_selected_json",
                value: [
                  {
                    addonSku: IRONWOOD_ACCENTS_ADDON_SKU,
                    qty: 2,
                    unitPriceDelta: 100,
                    label: "Ironwood Accents",
                  },
                  {
                    addonSku: CASTERS_ADDON_SKU,
                    qty: 1,
                    unitPriceDelta: 200,
                    label: "Casters (Wheels)",
                  },
                  {
                    addonSku: FLY_TABLE_ADDON_SKU,
                    qty: 1,
                    unitPriceDelta: 500,
                    label: "Fly Table",
                  },
                  {
                    addonSku: DEKTON_SIDE_ARM_ADDON_SKU,
                    qty: 1,
                    unitPriceDelta: 300,
                    label: "Dekton Sidearm",
                  },
                ],
              },
            ],
          }),
        ],
      }),
    );
    const skus = specs[0]!.addons.map((a) => a.sku);
    expect(skus).toEqual([
      IRONWOOD_ACCENTS_ADDON_SKU,
      CASTERS_ADDON_SKU,
      FLY_TABLE_ADDON_SKU,
      DEKTON_SIDE_ARM_ADDON_SKU,
    ]);
    expect(specs[0]!.addons.every((a) => a.fromStorefrontAddonsJson === true)).toBe(
      true,
    );
  });

  it("legacy-only ACF path still resolves Casters / Fly / Sidearm when Hub JSON absent", () => {
    const { specs } = extractWooLineSpecs(
      wooOrder({
        line_items: [
          wooLine({
            meta_data: [
              { key: "casters", value: "1" },
              { key: "fly_table", value: "1" },
              { key: "dekton_sidearm", value: "1" },
            ],
          }),
        ],
      }),
    );
    expect(specs[0]!.addons.map((a) => a.sku).sort()).toEqual(
      [CASTERS_ADDON_SKU, DEKTON_SIDE_ARM_ADDON_SKU, FLY_TABLE_ADDON_SKU].sort(),
    );
  });

  it("dedupe drops ACF companions when storefront JSON channel is present", () => {
    const out = dedupeLineAddonsPreferringStorefront(
      [
        {
          key: "casters",
          rawValue: "Casters",
          sku: CASTERS_ADDON_SKU,
          fromStorefrontAddonsJson: true,
        },
        { key: "casters", rawValue: "1", sku: CASTERS_ADDON_SKU },
        { key: "fly_tables", rawValue: "1", sku: FLY_TABLE_ADDON_SKU },
      ],
      { storefrontJsonPresent: true },
    );
    expect(out).toHaveLength(1);
    expect(out[0]?.fromStorefrontAddonsJson).toBe(true);
  });
});

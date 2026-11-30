import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  IRONWOOD_ACCENTS_ADDON_SKU,
  SLIDE_TABLE_UPGRADE_ADDON_SKU,
  resolveListingStorefrontAddons,
  serializeAddonsForWooFeed,
  type StorefrontAddonView,
} from "@/server/ecommerce/storefront-addons";
import {
  BUILTIN_SHIP_PROFILES,
  LTL_PALLET_MAX_CONTENT_WEIGHT_LB,
  LTL_PALLET_MAX_HEIGHT_IN,
  consolidatePallets,
  inferFallbackCategory,
  isParcelLike,
  lookupBuiltinShipProfile,
  resolveCartItems,
  type CatalogDimRow,
  type ResolvedShipItem,
} from "@/server/shipping/woo-checkout-quote";
import { CCPATIO_HUB_SHIPPING_PHP } from "@/server/shipping/woo-shipping-plugin-zip";

const ADDON_CATALOG: StorefrontAddonView[] = [
  {
    addonSku: IRONWOOD_ACCENTS_ADDON_SKU,
    displayName: "Ironwood Accents",
    description: "$100 per arm",
    priceDelta: 100,
    pricingMode: "per_arm",
    applicableArchetypes: ["seating", "lounger", "dining"],
    katanaVariantId: null,
    katanaMatchedSku: IRONWOOD_ACCENTS_ADDON_SKU,
    katanaMatchedName: "Ironwood Accents",
    imageUrl: null,
    isActive: true,
    sortOrder: 70,
    updatedAt: "2026-11-30T00:00:00.000Z",
  },
  {
    addonSku: SLIDE_TABLE_UPGRADE_ADDON_SKU,
    displayName: "Slide Table Upgrade",
    description: "Slide-out",
    priceDelta: 250,
    pricingMode: "flat",
    applicableArchetypes: ["seating", "lounger", "dining", "table"],
    katanaVariantId: null,
    katanaMatchedSku: null,
    katanaMatchedName: null,
    imageUrl: null,
    isActive: true,
    sortOrder: 80,
    updatedAt: "2026-11-30T00:00:00.000Z",
  },
];

function ltlUnit(
  sku: string,
  lengthIn: number,
  widthIn: number,
  heightIn: number,
  weightLb: number,
  opts?: { stackable?: boolean },
): ResolvedShipItem {
  return {
    sku,
    canonicalSku: sku,
    quantity: 1,
    lengthIn,
    widthIn,
    heightIn,
    weightLb,
    freightClass: "175",
    shipMode: "ltl",
    stackable: opts?.stackable,
    usedFallbackDims: false,
    volumeIn3: lengthIn * widthIn * heightIn,
  };
}

describe("multi-item packaging consolidation", () => {
  it("combines compatible furniture into one 90×40×45 skid", () => {
    const packed = consolidatePallets([
      ltlUnit("SOFA-A", 84, 36, 20, 120),
      ltlUnit("OTTOMAN-B", 32, 32, 18, 40),
    ]);
    expect(packed.pallets).toHaveLength(1);
    expect(packed.pallets[0]!.heightIn).toBeLessThanOrEqual(LTL_PALLET_MAX_HEIGHT_IN);
    expect(packed.pallets[0]!.skus).toEqual(["SOFA-A", "OTTOMAN-B"]);
  });

  it("splits when stacked height would exceed 45\"", () => {
    const packed = consolidatePallets([
      ltlUnit("SOFA-A", 84, 36, 30, 120),
      ltlUnit("SOFA-B", 84, 36, 30, 120),
    ]);
    expect(packed.pallets.length).toBeGreaterThanOrEqual(2);
  });

  it("splits when content weight would exceed LTL_PALLET_MAX_CONTENT_WEIGHT_LB", () => {
    expect(LTL_PALLET_MAX_CONTENT_WEIGHT_LB).toBe(2000);
    const packed = consolidatePallets([
      ltlUnit("HEAVY-A", 40, 30, 12, 1100),
      ltlUnit("HEAVY-B", 40, 30, 12, 1100),
    ]);
    expect(packed.pallets).toHaveLength(2);
  });

  it("never co-stacks when stackable is false", () => {
    const packed = consolidatePallets([
      ltlUnit("CRATE-A", 40, 30, 12, 80, { stackable: false }),
      ltlUnit("CRATE-B", 40, 30, 12, 80, { stackable: true }),
    ]);
    expect(packed.pallets).toHaveLength(2);
  });

  it("rides Ironwood + Slide Table as parcel on furniture skid (0 extra pallets)", () => {
    const alias = new Map<string, string>([
      ["FIN-SOFA-84", "FIN-SOFA-84"],
      [IRONWOOD_ACCENTS_ADDON_SKU, IRONWOOD_ACCENTS_ADDON_SKU],
      [SLIDE_TABLE_UPGRADE_ADDON_SKU, SLIDE_TABLE_UPGRADE_ADDON_SKU],
    ]);
    const dims = new Map<string, CatalogDimRow>([
      [
        "FIN-SOFA-84",
        {
          globalSku: "FIN-SOFA-84",
          lengthIn: 84,
          widthIn: 36,
          heightIn: 32,
          weightLb: 140,
          shipMode: "ltl",
          ltlClass: "175",
          stackable: true,
        },
      ],
    ]);
    const resolved = resolveCartItems(
      [
        { sku: "FIN-SOFA-84", quantity: 1 },
        { sku: IRONWOOD_ACCENTS_ADDON_SKU, quantity: 1 },
        { sku: SLIDE_TABLE_UPGRADE_ADDON_SKU, quantity: 1 },
      ],
      alias,
      dims,
    );
    expect(resolved.find((r) => r.canonicalSku === IRONWOOD_ACCENTS_ADDON_SKU)?.shipMode).toBe(
      "parcel",
    );
    expect(resolved.find((r) => r.canonicalSku === SLIDE_TABLE_UPGRADE_ADDON_SKU)?.weightLb).toBe(12);
    expect(resolved.find((r) => r.canonicalSku === IRONWOOD_ACCENTS_ADDON_SKU)?.weightLb).toBe(3);
    const packed = consolidatePallets(resolved);
    expect(packed.pallets).toHaveLength(1);
    expect(packed.parcelItemCount).toBe(2);
    expect(packed.pallets[0]!.skus).toContain(IRONWOOD_ACCENTS_ADDON_SKU);
    expect(packed.pallets[0]!.skus).toContain(SLIDE_TABLE_UPGRADE_ADDON_SKU);
  });
});

describe("addon ship profile builtins — no phantom LTL fallback", () => {
  it("BUILTIN_SHIP_PROFILES cover Ironwood + Slide Table as parcel", () => {
    expect(BUILTIN_SHIP_PROFILES[IRONWOOD_ACCENTS_ADDON_SKU]?.shipMode).toBe("parcel");
    expect(BUILTIN_SHIP_PROFILES[IRONWOOD_ACCENTS_ADDON_SKU]?.weightLb).toBe(3);
    expect(BUILTIN_SHIP_PROFILES[SLIDE_TABLE_UPGRADE_ADDON_SKU]?.shipMode).toBe("parcel");
    expect(BUILTIN_SHIP_PROFILES[SLIDE_TABLE_UPGRADE_ADDON_SKU]?.weightLb).toBe(12);
    expect(lookupBuiltinShipProfile("ADD-IRN-ACC")?.weightLb).toBe(3);
  });

  it("inferFallbackCategory treats ADD-SLD-TBL as parcel (not table)", () => {
    expect(inferFallbackCategory(SLIDE_TABLE_UPGRADE_ADDON_SKU)).toBe("parcel");
    expect(inferFallbackCategory(IRONWOOD_ACCENTS_ADDON_SKU)).toBe("parcel");
  });

  it("isParcelLike recognizes Ironwood / Slide Table SKUs", () => {
    expect(
      isParcelLike({
        sku: IRONWOOD_ACCENTS_ADDON_SKU,
        shipMode: "ltl",
        weightLb: 3,
      }),
    ).toBe(true);
    expect(
      isParcelLike({
        sku: SLIDE_TABLE_UPGRADE_ADDON_SKU,
        shipMode: "parcel",
        weightLb: 12,
      }),
    ).toBe(true);
  });

  it("resolveCartItems without DB dims uses builtins — never 95 lb table fallback for Slide Table", () => {
    const resolved = resolveCartItems(
      [{ sku: SLIDE_TABLE_UPGRADE_ADDON_SKU, quantity: 1 }],
      new Map([[SLIDE_TABLE_UPGRADE_ADDON_SKU, SLIDE_TABLE_UPGRADE_ADDON_SKU]]),
      new Map(),
    );
    expect(resolved).toHaveLength(1);
    expect(resolved[0]!.shipMode).toBe("parcel");
    expect(resolved[0]!.weightLb).toBe(12);
    expect(resolved[0]!.usedFallbackDims).toBe(false);
  });
});

describe("per_arm feed serialization + WP plugin arm count", () => {
  it("serializeAddonsForWooFeed emits unit price for Ironwood (plugin multiplies by arms)", () => {
    const resolved = resolveListingStorefrontAddons(
      [
        { addonSku: IRONWOOD_ACCENTS_ADDON_SKU, enabled: true },
        { addonSku: SLIDE_TABLE_UPGRADE_ADDON_SKU, enabled: true },
      ],
      ADDON_CATALOG,
      { globalSku: "SA-BRO-S-96-FRAME" },
    );
    expect(resolved[0]!.priceDelta).toBe(200); // resolve-time line total
    const feed = serializeAddonsForWooFeed(resolved);
    expect(feed[0]).toMatchObject({
      addonSku: IRONWOOD_ACCENTS_ADDON_SKU,
      pricingMode: "per_arm",
      unitPrice: 100,
      priceDelta: 100,
      qty: 1,
    });
    expect(feed[1]).toMatchObject({
      addonSku: SLIDE_TABLE_UPGRADE_ADDON_SKU,
      pricingMode: "flat",
      priceDelta: 250,
    });
  });

  it("plugin PHP ships ccpatio_hub_arm_count_for_addon + per_arm pricingMode", () => {
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("function ccpatio_hub_arm_count_for_addon");
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("pricingMode");
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("per_arm");
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("auto × arms");
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("ship one parcel per cart line");
  });
});

describe("migration 0070 journaled", () => {
  it("drizzle journal includes 0070_ironwood_slide_table_addons", () => {
    const journal = JSON.parse(
      fs.readFileSync(
        path.resolve(process.cwd(), "src/server/db/migrations/meta/_journal.json"),
        "utf8",
      ),
    ) as { entries: Array<{ tag: string }> };
    expect(journal.entries.some((e) => e.tag === "0070_ironwood_slide_table_addons")).toBe(true);
  });
});

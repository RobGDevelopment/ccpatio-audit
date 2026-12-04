import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  DEKTON_SIDE_ARM_ADDON_SKU,
  DEKTON_SIDE_ARM_UNIT_PRICE_USD,
  IRONWOOD_ACCENTS_ADDON_SKU,
  LARGE_LUMBAR_ADDON_SKU,
  LEGACY_SQUARE_PILLOW_21_ADDON_SKU,
  SLIDE_TABLE_DISPLAY_NAME,
  SLIDE_TABLE_UPGRADE_ADDON_SKU,
  SLIDE_TABLE_UPGRADE_PRICE_USD,
  SQUARE_PILLOW_17_ADDON_SKU,
  SQUARE_PILLOW_23_ADDON_SKU,
  WEATHER_PROOF_COVER_ADDON_SKU,
  WEATHER_PROOF_COVER_PRICE_USD,
  addonRequiresDektonFinish,
  canonicalizeStorefrontAddonSku,
  isRemovedStorefrontAddon,
  normalizeAssignedAddonEntries,
  resolveListingStorefrontAddons,
  serializeAddonsForWooFeed,
  type StorefrontAddonView,
} from "@/server/ecommerce/storefront-addons";
import {
  buildWebsiteFamilyCards,
  pruneVariationsToAllowedSizes,
  resolveFeedVariationAxes,
  type WebsiteFamilySourceRow,
} from "@/server/ecommerce/website-families";
import {
  buildSurgicalWooPayload,
  type HubParentInput,
} from "@/server/woocommerce/woo-catalog-sync";

function read(rel: string): string {
  return fs.readFileSync(path.resolve(process.cwd(), rel), "utf8");
}

const CATALOG: StorefrontAddonView[] = [
  {
    addonSku: SQUARE_PILLOW_17_ADDON_SKU,
    displayName: '17" × 17" Square Throw Pillow',
    description: "17x17 square",
    priceDelta: 85,
    pricingMode: "flat",
    applicableArchetypes: ["seating", "lounger"],
    katanaVariantId: null,
    katanaMatchedSku: "FIN-CAB-MIS-17X17",
    katanaMatchedName: null,
    imageUrl: null,
    isActive: true,
    sortOrder: 10,
    updatedAt: "2026-11-30T00:00:00.000Z",
  },
  {
    addonSku: SQUARE_PILLOW_23_ADDON_SKU,
    displayName: '23" × 23" Square Throw Pillow',
    description: "23x23 square",
    priceDelta: 95,
    pricingMode: "flat",
    applicableArchetypes: ["seating", "lounger"],
    katanaVariantId: null,
    katanaMatchedSku: "FIN-CAB-MIS-23X23",
    katanaMatchedName: null,
    imageUrl: null,
    isActive: true,
    sortOrder: 20,
    updatedAt: "2026-11-30T00:00:00.000Z",
  },
  {
    addonSku: LARGE_LUMBAR_ADDON_SKU,
    displayName: '12" × 24" Pillow (Large Lumbar)',
    description: "12x24 lumbar",
    priceDelta: 90,
    pricingMode: "flat",
    applicableArchetypes: ["seating", "lounger", "dining"],
    katanaVariantId: null,
    katanaMatchedSku: "FIN-CAB-MIS-12X24",
    katanaMatchedName: null,
    imageUrl: null,
    isActive: true,
    sortOrder: 35,
    updatedAt: "2026-11-30T00:00:00.000Z",
  },
  {
    addonSku: WEATHER_PROOF_COVER_ADDON_SKU,
    displayName: "Weather-Proof Covers",
    description: "Cover",
    priceDelta: WEATHER_PROOF_COVER_PRICE_USD,
    pricingMode: "flat",
    applicableArchetypes: ["seating", "lounger", "dining", "table"],
    katanaVariantId: null,
    katanaMatchedSku: null,
    katanaMatchedName: null,
    imageUrl: null,
    isActive: true,
    sortOrder: 40,
    updatedAt: "2026-11-30T00:00:00.000Z",
  },
  {
    addonSku: DEKTON_SIDE_ARM_ADDON_SKU,
    displayName: 'Welded Dekton Side Arm (8" Wide)',
    description: "8in side arm",
    priceDelta: DEKTON_SIDE_ARM_UNIT_PRICE_USD,
    pricingMode: "per_arm",
    applicableArchetypes: ["seating", "lounger", "dining"],
    katanaVariantId: null,
    katanaMatchedSku: DEKTON_SIDE_ARM_ADDON_SKU,
    katanaMatchedName: null,
    imageUrl: null,
    isActive: true,
    sortOrder: 75,
    updatedAt: "2026-11-30T00:00:00.000Z",
  },
  {
    addonSku: SLIDE_TABLE_UPGRADE_ADDON_SKU,
    displayName: SLIDE_TABLE_DISPLAY_NAME,
    description: "12x30 welded slide table",
    priceDelta: SLIDE_TABLE_UPGRADE_PRICE_USD,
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
  {
    addonSku: IRONWOOD_ACCENTS_ADDON_SKU,
    displayName: "Ironwood Accents",
    description: "$100/arm",
    priceDelta: 100,
    pricingMode: "per_arm",
    applicableArchetypes: ["seating", "lounger", "dining"],
    katanaVariantId: null,
    katanaMatchedSku: IRONWOOD_ACCENTS_ADDON_SKU,
    katanaMatchedName: null,
    imageUrl: null,
    isActive: true,
    sortOrder: 70,
    updatedAt: "2026-11-30T00:00:00.000Z",
  },
];

function familyRow(sku: string, name: string): WebsiteFamilySourceRow {
  return {
    globalSku: sku,
    productName: name,
    storefrontDisplayTitle: name,
    aluminumMsrpValue: 1000,
  };
}

describe("0074 migration — welded add-ons + 17×17 pillow replace 21×21", () => {
  it("seeds Welded Slide Table $500, Side Arm $300/side, Weather-Proof $250, 17×17 pillow", () => {
    const sql = read(
      "src/server/db/migrations/0074_welded_addons_pillows_and_weather_cover.sql",
    );
    expect(sql).toContain("ADD-SLD-TBL");
    expect(sql).toContain("500.00");
    expect(sql).toContain('Welded Slide Table (12"×30")');
    expect(sql).toContain(DEKTON_SIDE_ARM_ADDON_SKU);
    expect(sql).toContain("300.00");
    expect(sql).toContain("per_arm");
    expect(sql).toContain("Weather-Proof Covers");
    expect(sql).toContain("250.00");
    expect(sql).toContain(SQUARE_PILLOW_17_ADDON_SKU);
    expect(sql).toContain(SQUARE_PILLOW_23_ADDON_SKU);
    expect(sql).toContain(LARGE_LUMBAR_ADDON_SKU);
    expect(sql).toContain(LEGACY_SQUARE_PILLOW_21_ADDON_SKU);
    expect(sql).toMatch(/is_active"\s*=\s*false/);
    expect(sql.replace(/--.*$/gm, "")).not.toMatch(/\bDROP\b|\bTRUNCATE\b/i);

    const journal = JSON.parse(
      read("src/server/db/migrations/meta/_journal.json"),
    ) as { entries: Array<{ tag: string }> };
    expect(
      journal.entries.some((e) => e.tag === "0074_welded_addons_pillows_and_weather_cover"),
    ).toBe(true);
  });
});

describe("Portal toggle roster — serialize add-ons for _ccpatio_addons_json", () => {
  it("resolves Welded Slide Table at $500 flat with mandatory Dekton finish", () => {
    expect(SLIDE_TABLE_UPGRADE_PRICE_USD).toBe(500);
    expect(addonRequiresDektonFinish(SLIDE_TABLE_UPGRADE_ADDON_SKU)).toBe(true);
    const resolved = resolveListingStorefrontAddons(
      [{ addonSku: SLIDE_TABLE_UPGRADE_ADDON_SKU, enabled: true }],
      CATALOG,
      { globalSku: "FIN-BRV-ARM-SOF-96X34" },
    );
    expect(resolved).toHaveLength(1);
    expect(resolved[0]).toMatchObject({
      addonSku: SLIDE_TABLE_UPGRADE_ADDON_SKU,
      label: SLIDE_TABLE_DISPLAY_NAME,
      priceDelta: 500,
      pricingMode: "flat",
      requiresDektonFinish: true,
    });
    const feed = serializeAddonsForWooFeed(resolved);
    expect(feed[0]!.requiresDektonFinish).toBe(true);
    expect(JSON.stringify(feed)).toContain(SLIDE_TABLE_UPGRADE_ADDON_SKU);
  });

  it("resolves Welded Dekton Side Arm at $300/side with Dekton finish required", () => {
    expect(addonRequiresDektonFinish(DEKTON_SIDE_ARM_ADDON_SKU)).toBe(true);
    const resolved = resolveListingStorefrontAddons(
      [{ addonSku: DEKTON_SIDE_ARM_ADDON_SKU, enabled: true }],
      CATALOG,
      { globalSku: "FIN-BRV-ARM-SOF-96X34", armCount: 2 },
    );
    expect(resolved[0]).toMatchObject({
      addonSku: DEKTON_SIDE_ARM_ADDON_SKU,
      unitPrice: 300,
      qty: 2,
      priceDelta: 600,
      pricingMode: "per_arm",
      requiresDektonFinish: true,
    });
    const feed = serializeAddonsForWooFeed(resolved);
    expect(feed[0]).toMatchObject({
      priceDelta: 300,
      unitPrice: 300,
      qty: 1,
      pricingMode: "per_arm",
      requiresDektonFinish: true,
    });
  });

  it("resolves Weather-Proof Covers at $250 and pillows 17 / 23 / 12×24", () => {
    const resolved = resolveListingStorefrontAddons(
      [
        { addonSku: WEATHER_PROOF_COVER_ADDON_SKU, enabled: true },
        { addonSku: SQUARE_PILLOW_17_ADDON_SKU, enabled: true },
        { addonSku: SQUARE_PILLOW_23_ADDON_SKU, enabled: true },
        { addonSku: LARGE_LUMBAR_ADDON_SKU, enabled: true },
        { addonSku: LEGACY_SQUARE_PILLOW_21_ADDON_SKU, enabled: true },
      ],
      CATALOG,
    );
    expect(resolved.map((r) => [r.addonSku, r.priceDelta])).toEqual([
      [SQUARE_PILLOW_17_ADDON_SKU, 85],
      [SQUARE_PILLOW_23_ADDON_SKU, 95],
      [LARGE_LUMBAR_ADDON_SKU, 90],
      [WEATHER_PROOF_COVER_ADDON_SKU, 250],
    ]);
    expect(resolved.every((r) => r.addonSku !== LEGACY_SQUARE_PILLOW_21_ADDON_SKU)).toBe(
      true,
    );
  });

  it("rewrites 21×21 assignments to 17×17 and retires 21×21", () => {
    expect(isRemovedStorefrontAddon(LEGACY_SQUARE_PILLOW_21_ADDON_SKU)).toBe(true);
    expect(canonicalizeStorefrontAddonSku(LEGACY_SQUARE_PILLOW_21_ADDON_SKU)).toBe(
      SQUARE_PILLOW_17_ADDON_SKU,
    );
    const normalized = normalizeAssignedAddonEntries([
      { addonSku: LEGACY_SQUARE_PILLOW_21_ADDON_SKU, enabled: true, priceOverride: 80 },
      { addonSku: "ADD-QDR-COR", enabled: true },
      { addonSku: WEATHER_PROOF_COVER_ADDON_SKU, enabled: true },
    ]);
    expect(normalized).toEqual([
      { addonSku: SQUARE_PILLOW_17_ADDON_SKU, enabled: true, priceOverride: 80 },
      { addonSku: WEATHER_PROOF_COVER_ADDON_SKU, enabled: true, priceOverride: null },
    ]);
  });

  it("keeps Ironwood Accents active and ADD-QDR-COR permanently excluded", () => {
    expect(isRemovedStorefrontAddon("ADD-QDR-COR")).toBe(true);
    const resolved = resolveListingStorefrontAddons(
      [
        { addonSku: IRONWOOD_ACCENTS_ADDON_SKU, enabled: true },
        { addonSku: "ADD-QDR-COR", enabled: true },
      ],
      CATALOG,
      { globalSku: "FIN-TAY-DIN-CHA-24X23" },
    );
    expect(resolved.map((r) => r.addonSku)).toEqual([IRONWOOD_ACCENTS_ADDON_SKU]);
  });

  it("portal drawer still lists catalog add-ons dynamically (SKU immutable on save)", () => {
    const drawer = read(
      "src/app/embed/admin/master-catalog/ecommerce/PortalProductDrawer.tsx",
    );
    expect(drawer).toContain("portal-drawer-addons");
    expect(drawer).toContain("isRemovedStorefrontAddon");
    expect(drawer).toContain("saveStorefrontAddonAction");
    const actions = read("src/app/embed/admin/master-catalog/actions.ts");
    expect(actions).toContain("normalizeAssignedAddonEntries");
    expect(actions).toContain("Add-on SKUs are immutable");
  });
});

describe("Size-only products — suppress Configuration + prune unmapped sizes", () => {
  it("resolveFeedVariationAxes omits Configuration for size_only and singleton options", () => {
    const sizeOnly = resolveFeedVariationAxes({
      axisMode: "size_only",
      sizeOptions: ['72" × 22"', '84" × 22"', '96" × 22"'],
      configurationOptions: ["Armless"],
      facingOptions: [],
    });
    expect(sizeOnly.selectConfigurationOptions).toEqual([]);
    expect(sizeOnly.selectSizeOptions).toEqual(['72" × 22"', '84" × 22"', '96" × 22"']);
    expect(sizeOnly.emitConfigurationAttribute).toBe(false);

    const singleton = resolveFeedVariationAxes({
      axisMode: "size_only",
      sizeOptions: ['72" × 22"'],
      configurationOptions: ["Armless"],
    });
    expect(singleton.selectSizeOptions).toEqual([]);
    expect(singleton.selectConfigurationOptions).toEqual([]);
  });

  it("buildWebsiteFamilyCards size-only family still has axisMode size_only", () => {
    const rows = [72, 84, 96].map((w) =>
      familyRow(`FIN-BRV-ARM-SOF-${w}X34`, `BRAVADA SOFA ${w}" x 34" x 31"`),
    );
    const [card] = buildWebsiteFamilyCards(rows);
    expect(card!.axisMode).toBe("size_only");
    expect(card!.sizeOptions.length).toBeGreaterThanOrEqual(2);
    const axes = resolveFeedVariationAxes({
      axisMode: card!.axisMode,
      sizeOptions: card!.sizeOptions,
      configurationOptions: card!.configurationOptions.length
        ? card!.configurationOptions
        : ["Armless"],
    });
    expect(axes.selectConfigurationOptions).toEqual([]);
    expect(axes.selectSizeOptions.length).toBeGreaterThanOrEqual(2);
  });

  it("pruneVariationsToAllowedSizes drops leaked collection sizes", () => {
    const pruned = pruneVariationsToAllowedSizes(
      [
        { globalSku: "A", sizeLabel: '72" × 34"' },
        { globalSku: "B", sizeLabel: '96" × 34"' },
        { globalSku: "LEAK", sizeLabel: '120" × 34"' },
      ],
      ['72" × 34"', '96" × 34"'],
    );
    expect(pruned.map((v) => v.globalSku)).toEqual(["A", "B"]);
  });

  it("woo-catalog-sync omits Select Configuration when only size varies", () => {
    const parent: HubParentInput = {
      name: "Bravada Armless Sofa",
      sku: "FIN-BRV-ARM-SOF-PARENT",
      status: "publish",
      productType: "variable",
      variations: [
        {
          sku: "FIN-BRV-ARM-SOF-72X34",
          regularPrice: 2000,
          weightLb: 120,
          lengthIn: 72,
          widthIn: 34,
          heightIn: 31,
          sizeLabel: '72" × 34"',
          configLabel: "Armless",
          facing: null,
        },
        {
          sku: "FIN-BRV-ARM-SOF-96X34",
          regularPrice: 2400,
          weightLb: 140,
          lengthIn: 96,
          widthIn: 34,
          heightIn: 31,
          sizeLabel: '96" × 34"',
          configLabel: "Armless",
          facing: null,
        },
      ],
    };
    const built = buildSurgicalWooPayload(parent, {
      weightUnit: "lb",
      dimensionUnit: "in",
    });
    const attrNames = (built.product.attributes as Array<{ name: string }>).map(
      (a) => a.name,
    );
    expect(attrNames).toContain("Select Size");
    expect(attrNames).not.toContain("Select Configuration");
  });

  it("WP plugin ZIP enforces count>=2 axes and prunes unmapped child variations", () => {
    const php = read("src/server/shipping/woo-shipping-plugin-zip.ts");
    expect(php).toContain("count( $size_opts ) >= 2");
    expect(php).toContain("count( $conf_opts ) >= 2");
    expect(php).toContain("Prune unmapped");
    expect(php).toContain("requiresDektonFinish");
    expect(php).toContain("ccpatio_addons_dekton");
    expect(php).toContain("Dekton finish required");
    // A1: leftover singleton Select Size must be deleted on pull, not skipped when $attrs empty.
    expect(php).toContain("ALWAYS set_attributes (even empty)");
    expect(php).toContain("Actively clear taxonomy term bindings for suppressed singleton axes");
  });
});

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { sanitizePortalActionError } from "@/server/ecommerce/portal-action-errors";
import {
  IRONWOOD_ACCENTS_ADDON_SKU,
  IRONWOOD_ACCENTS_UNIT_PRICE_USD,
  SLIDE_TABLE_UPGRADE_ADDON_SKU,
  SLIDE_TABLE_UPGRADE_PRICE_USD,
  armCountForAddonPricing,
  computeAddonLinePrice,
  computeDefaultAssignedAddons,
  formatAddonPriceLabel,
  normalizePricingMode,
  resolveListingStorefrontAddons,
  serializeAddonsForWooFeed,
  type StorefrontAddonView,
} from "@/server/ecommerce/storefront-addons";
import { ecommerce_storefront_addons } from "@/server/db/schema";

const CATALOG: StorefrontAddonView[] = [
  {
    addonSku: "ADD-PRO-COV",
    displayName: "All-Weather Protective Furniture Cover",
    description: "Cover",
    priceDelta: 195,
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
    addonSku: IRONWOOD_ACCENTS_ADDON_SKU,
    displayName: "Ironwood Accents",
    description: "$100 per arm",
    priceDelta: IRONWOOD_ACCENTS_UNIT_PRICE_USD,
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
    displayName: 'Welded Slide Table (12"×30")',
    description: "Welded 12x30 slide table",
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
];

describe("catalog save — logistics_profiles upsert + sanitized errors", () => {
  it("savePortalProductDetail upserts logistics_profiles on katana_variant_id and never inserts without it", () => {
    const actionsSrc = fs.readFileSync(
      path.resolve(process.cwd(), "src/app/embed/admin/master-catalog/actions.ts"),
      "utf8",
    );
    expect(actionsSrc).toContain("target: logistics_profiles.katana_variant_id");
    expect(actionsSrc).toContain("katana_variant_id: katanaVariantId");
    expect(actionsSrc.toLowerCase()).toContain("never insert");
    expect(actionsSrc).toContain("sanitizePortalActionError");
    // Regression: prior bug inserted only variant_sku (NOT NULL katana_variant_id missing).
    expect(actionsSrc).not.toMatch(
      /\.insert\(logistics_profiles\)\s*\.values\(\{\s*variant_sku:\s*row\.globalSku/,
    );
  });

  it("sanitizePortalActionError strips raw SQL / Failed query dumps (no logistics_profiles leak)", () => {
    const rawSql =
      'Failed query: insert into "logistics_profiles" ("katana_variant_id", "variant_sku", "weight_lb") values ($1, $2, $3) params: , SA-BRO-S-72-FRAME, 85';
    const sanitized = sanitizePortalActionError(rawSql);
    expect(sanitized).not.toMatch(/insert into/i);
    expect(sanitized).not.toContain("logistics_profiles");
    expect(sanitized).not.toContain("$1");
    expect(sanitized.toLowerCase()).toContain("shipping profile");

    const katanaMisread =
      'Failed query: insert into "katana_profiles" ("katana_variant_id") values ($1)';
    expect(sanitizePortalActionError(katanaMisread)).not.toMatch(/insert into/i);

    expect(sanitizePortalActionError("Display name is required.")).toBe(
      "Display name is required.",
    );
  });
});

describe("Ironwood Accents — $100 per arm", () => {
  it("armCountForAddonPricing: 0 / 1 / 2 from SKU grammar", () => {
    expect(armCountForAddonPricing("SA-BRO-S-72-ARMLESS-FRAME")).toBe(0);
    expect(armCountForAddonPricing("SA-BRO-C-72X34-LS-FRAME")).toBe(1);
    expect(armCountForAddonPricing("SA-BRO-S-96-FRAME")).toBe(2);
    expect(armCountForAddonPricing("SA-OCE-S-96-FRAME")).toBe(2);
  });

  it("computeAddonLinePrice: $100 × armCount (2 arms = $200)", () => {
    expect(
      computeAddonLinePrice({
        unitPrice: IRONWOOD_ACCENTS_UNIT_PRICE_USD,
        pricingMode: "per_arm",
        armCount: 1,
      }),
    ).toEqual({ unitPrice: 100, qty: 1, priceDelta: 100 });
    expect(
      computeAddonLinePrice({
        unitPrice: IRONWOOD_ACCENTS_UNIT_PRICE_USD,
        pricingMode: "per_arm",
        armCount: 2,
      }),
    ).toEqual({ unitPrice: 100, qty: 2, priceDelta: 200 });
    expect(
      computeAddonLinePrice({
        unitPrice: IRONWOOD_ACCENTS_UNIT_PRICE_USD,
        pricingMode: "per_arm",
        armCount: 0,
      }),
    ).toEqual({ unitPrice: 100, qty: 0, priceDelta: 0 });
  });

  it("resolveListingStorefrontAddons multiplies Ironwood by arm count from product SKU", () => {
    const resolved = resolveListingStorefrontAddons(
      [{ addonSku: IRONWOOD_ACCENTS_ADDON_SKU, enabled: true, priceOverride: null }],
      CATALOG,
      { globalSku: "SA-BRO-S-96-FRAME" },
    );
    expect(resolved).toHaveLength(1);
    expect(resolved[0]).toMatchObject({
      addonSku: IRONWOOD_ACCENTS_ADDON_SKU,
      pricingMode: "per_arm",
      unitPrice: 100,
      qty: 2,
      priceDelta: 200,
    });
    expect(formatAddonPriceLabel(100, "per_arm")).toBe("(+\$100.00 / arm)");
  });

  it("Ironwood + Slide Table stay opt-in (not archetype auto-defaults)", () => {
    const defaults = computeDefaultAssignedAddons(
      { archetype: "sectional", globalSku: "SA-BRO-S-96-FRAME", productName: "Brooklyn Sofa" },
      CATALOG,
    );
    expect(defaults.map((d) => d.addonSku)).toEqual(["ADD-PRO-COV"]);
    expect(defaults.map((d) => d.addonSku)).not.toContain(IRONWOOD_ACCENTS_ADDON_SKU);
    expect(defaults.map((d) => d.addonSku)).not.toContain(SLIDE_TABLE_UPGRADE_ADDON_SKU);
  });
});

describe("Slide Table Upgrade — availability & serialization", () => {
  it("seeds migration 0070 + Drizzle pricing_mode column + journal entry", () => {
    const sqlPath = path.resolve(
      process.cwd(),
      "src/server/db/migrations/0070_ironwood_slide_table_addons.sql",
    );
    const sqlText = fs.readFileSync(sqlPath, "utf8");
    expect(sqlText).toContain("pricing_mode");
    expect(sqlText).toContain(IRONWOOD_ACCENTS_ADDON_SKU);
    expect(sqlText).toContain("Ironwood Accents");
    expect(sqlText).toContain("per_arm");
    expect(sqlText).toContain(SLIDE_TABLE_UPGRADE_ADDON_SKU);
    expect(sqlText).toContain("Slide Table Upgrade");
    expect(sqlText.replace(/--.*$/gm, "")).not.toMatch(/\bDROP\b|\bTRUNCATE\b/i);

    const sql0074 = fs.readFileSync(
      path.resolve(
        process.cwd(),
        "src/server/db/migrations/0074_welded_addons_pillows_and_weather_cover.sql",
      ),
      "utf8",
    );
    expect(sql0074).toContain(SLIDE_TABLE_UPGRADE_ADDON_SKU);
    expect(sql0074).toContain("500.00");
    expect(sql0074).toContain('Welded Slide Table (12"×30")');

    const journal = JSON.parse(
      fs.readFileSync(
        path.resolve(process.cwd(), "src/server/db/migrations/meta/_journal.json"),
        "utf8",
      ),
    ) as { entries: Array<{ tag: string }> };
    expect(journal.entries.some((e) => e.tag === "0070_ironwood_slide_table_addons")).toBe(true);

    expect(ecommerce_storefront_addons.pricing_mode.name).toBe("pricing_mode");
    expect(normalizePricingMode("per_arm")).toBe("per_arm");
    expect(normalizePricingMode(null, IRONWOOD_ACCENTS_ADDON_SKU)).toBe("per_arm");
  });

  it("serializeAddonsForWooFeed keeps Ironwood at unit $100 for variable-family WP pricing", () => {
    const resolved = resolveListingStorefrontAddons(
      [{ addonSku: IRONWOOD_ACCENTS_ADDON_SKU, enabled: true }],
      CATALOG,
      { globalSku: "SA-BRO-S-96-FRAME" },
    );
    expect(resolved[0]!.priceDelta).toBe(200);
    const feed = serializeAddonsForWooFeed(resolved);
    expect(feed[0]!.priceDelta).toBe(100);
    expect(feed[0]!.unitPrice).toBe(100);
    expect(feed[0]!.pricingMode).toBe("per_arm");
  });

  it("resolves Welded Slide Table as flat $500 and serializes with Ironwood in _ccpatio_addons payload shape", () => {
    expect(SLIDE_TABLE_UPGRADE_PRICE_USD).toBe(500);
    const resolved = resolveListingStorefrontAddons(
      [
        { addonSku: IRONWOOD_ACCENTS_ADDON_SKU, enabled: true },
        { addonSku: SLIDE_TABLE_UPGRADE_ADDON_SKU, enabled: true },
      ],
      CATALOG,
      { globalSku: "SA-BRO-C-72X34-LS-FRAME", armCount: 1 },
    );
    expect(resolved.map((r) => [r.addonSku, r.priceDelta, r.pricingMode, r.qty])).toEqual([
      [IRONWOOD_ACCENTS_ADDON_SKU, 100, "per_arm", 1],
      [SLIDE_TABLE_UPGRADE_ADDON_SKU, 500, "flat", 1],
    ]);
    expect(resolved.find((r) => r.addonSku === SLIDE_TABLE_UPGRADE_ADDON_SKU)?.requiresDektonFinish).toBe(
      true,
    );
    const json = JSON.stringify(resolved);
    expect(json).toContain(SLIDE_TABLE_UPGRADE_ADDON_SKU);
    expect(json).toContain("Welded Slide Table");
    expect(json).toContain('"priceDelta":500');
    expect(json).toContain('"pricingMode":"flat"');
    expect(json).toContain('"requiresDektonFinish":true');
    expect(formatAddonPriceLabel(500, "flat")).toBe("(+\$500.00)");
  });
});

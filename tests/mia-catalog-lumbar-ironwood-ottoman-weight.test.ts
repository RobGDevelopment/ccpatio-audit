import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  deriveFreightFromBuildDims,
  preferShipOverLegacyDim,
  resolveRosterNetDims,
  unitPackagingTareLb,
} from "@/server/ecommerce/build-dims";
import {
  isFreightWeightOperatorLocked,
  recalculateFreightFromBuildDimensions,
  resolveWeightAfterDimensionUpdate,
} from "@/server/ecommerce/portal-merchandising";
import {
  LARGE_LUMBAR_ADDON_PRICE_USD,
  LARGE_LUMBAR_ADDON_SKU,
  IRONWOOD_ACCENTS_ADDON_SKU,
  IRONWOOD_ACCENTS_UNIT_PRICE_USD,
  SMALL_LUMBAR_ADDON_SKU,
  TAYLOR_CHAIR_ARMLESS_SKU,
  TAYLOR_CHAIR_WITH_ARMS_SKU,
  armCountForAddonPricing,
  computeAddonLinePrice,
  estimateAddonWeightLb,
  productSupportsIronwoodAccents,
  resolveListingStorefrontAddons,
  serializeAddonsForWooFeed,
  type StorefrontAddonView,
} from "@/server/ecommerce/storefront-addons";
import {
  BUILTIN_SHIP_PROFILES,
  lookupBuiltinShipProfile,
} from "@/server/shipping/woo-checkout-quote";
import { estimateHeuristicLogistics } from "@/lib/heuristic-logistics";

const ROOT = process.cwd();

function read(rel: string) {
  return readFileSync(join(ROOT, rel), "utf8");
}

const ironwoodCatalog: StorefrontAddonView = {
  addonSku: IRONWOOD_ACCENTS_ADDON_SKU,
  displayName: "Ironwood Accents",
  description: "Solid ironwood arm accents priced at $100 per arm.",
  priceDelta: IRONWOOD_ACCENTS_UNIT_PRICE_USD,
  pricingMode: "per_arm",
  applicableArchetypes: ["seating", "lounger", "dining"],
  katanaVariantId: null,
  katanaMatchedSku: IRONWOOD_ACCENTS_ADDON_SKU,
  katanaMatchedName: "Ironwood Accents",
  imageUrl: null,
  isActive: true,
  sortOrder: 70,
  updatedAt: new Date(0).toISOString(),
};

const smallLumbar: StorefrontAddonView = {
  addonSku: SMALL_LUMBAR_ADDON_SKU,
  displayName: 'Small Lumbar Pillow (12" × 22")',
  description: "12x22 lumbar",
  priceDelta: 80,
  pricingMode: "flat",
  applicableArchetypes: ["seating", "lounger", "dining"],
  katanaVariantId: null,
  katanaMatchedSku: SMALL_LUMBAR_ADDON_SKU,
  katanaMatchedName: null,
  imageUrl: null,
  isActive: true,
  sortOrder: 30,
  updatedAt: new Date(0).toISOString(),
};

const largeLumbar: StorefrontAddonView = {
  addonSku: LARGE_LUMBAR_ADDON_SKU,
  displayName: 'Large Lumbar Pillow (12" × 24")',
  description: "12x24 lumbar",
  priceDelta: LARGE_LUMBAR_ADDON_PRICE_USD,
  pricingMode: "flat",
  applicableArchetypes: ["seating", "lounger", "dining"],
  katanaVariantId: null,
  katanaMatchedSku: "FIN-CAB-MIS-12X24",
  katanaMatchedName: 'LUMBAR PILLOW 12" X 24"',
  imageUrl: null,
  isActive: true,
  sortOrder: 35,
  updatedAt: new Date(0).toISOString(),
};

describe("Mia catalog — Large Lumbar Pillow", () => {
  it("seeds FIN-LMB-MIS-12X24 as Large Lumbar alongside Small in migration 0072", () => {
    const sql = read("src/server/db/migrations/0072_mia_lumbar_ironwood_ottoman_weight.sql");
    expect(sql).toContain(LARGE_LUMBAR_ADDON_SKU);
    expect(sql).toContain("Large Lumbar Pillow");
    expect(sql).toContain(SMALL_LUMBAR_ADDON_SKU);
    expect(sql).toContain("Small Lumbar Pillow");
    expect(sql).toContain("90.00");

    const journal = JSON.parse(read("src/server/db/migrations/meta/_journal.json")) as {
      entries: Array<{ tag: string }>;
    };
    expect(journal.entries.some((e) => e.tag === "0072_mia_lumbar_ironwood_ottoman_weight")).toBe(
      true,
    );
  });

  it("Katana pillow probes no longer collapse Large 12×24 into Small 12×22", () => {
    const src = read("scripts/ops/apply-katana-matcher-and-addons-migration.ts");
    expect(src).toContain(`"${LARGE_LUMBAR_ADDON_SKU}"`);
    expect(src).toMatch(
      /FIN-LMB-MIS-12X22":\s*\["FIN-LMB-MIS-12X22"\]/,
    );
    expect(src).not.toMatch(
      /FIN-LMB-MIS-12X22":\s*\[[^\]]*FIN-CAB-MIS-12X24/,
    );
  });

  it("resolves + serializes Small and Large lumbar together for Woo feed", () => {
    const resolved = resolveListingStorefrontAddons(
      [
        { addonSku: SMALL_LUMBAR_ADDON_SKU, enabled: true },
        { addonSku: LARGE_LUMBAR_ADDON_SKU, enabled: true },
      ],
      [smallLumbar, largeLumbar, ironwoodCatalog],
    );
    expect(resolved.map((a) => a.addonSku)).toEqual([
      SMALL_LUMBAR_ADDON_SKU,
      LARGE_LUMBAR_ADDON_SKU,
    ]);
    expect(resolved.find((a) => a.addonSku === LARGE_LUMBAR_ADDON_SKU)?.priceDelta).toBe(90);
    expect(estimateAddonWeightLb(LARGE_LUMBAR_ADDON_SKU)).toBe(4);

    const feed = serializeAddonsForWooFeed(resolved);
    expect(feed.some((a) => a.addonSku === LARGE_LUMBAR_ADDON_SKU && a.label.includes("Large"))).toBe(
      true,
    );
    expect(lookupBuiltinShipProfile(LARGE_LUMBAR_ADDON_SKU)?.weightLb).toBe(5);
    expect(BUILTIN_SHIP_PROFILES[LARGE_LUMBAR_ADDON_SKU]).toBeTruthy();
  });
});

describe("Mia catalog — Taylor Chair with Arms Ironwood Accents", () => {
  it("migration 0072 enables Ironwood on FIN-TAY-DIN-CHA-24X23 only", () => {
    const sql = read("src/server/db/migrations/0072_mia_lumbar_ironwood_ottoman_weight.sql");
    expect(sql).toContain(TAYLOR_CHAIR_WITH_ARMS_SKU);
    expect(sql).toContain(IRONWOOD_ACCENTS_ADDON_SKU);
    expect(sql).toContain('WHERE el."global_sku" = \'FIN-TAY-DIN-CHA-24X23\'');
    expect(sql).not.toContain(`WHERE el."global_sku" = '${TAYLOR_CHAIR_ARMLESS_SKU}'`);
  });

  it("prices Ironwood at $100/arm × 2 arms = $200 on Taylor with Arms", () => {
    expect(armCountForAddonPricing(TAYLOR_CHAIR_WITH_ARMS_SKU)).toBe(2);
    expect(productSupportsIronwoodAccents(TAYLOR_CHAIR_WITH_ARMS_SKU, "Taylor Chair w/ Arms")).toBe(
      true,
    );

    const priced = computeAddonLinePrice({
      unitPrice: IRONWOOD_ACCENTS_UNIT_PRICE_USD,
      pricingMode: "per_arm",
      armCount: armCountForAddonPricing(TAYLOR_CHAIR_WITH_ARMS_SKU),
    });
    expect(priced).toEqual({ unitPrice: 100, qty: 2, priceDelta: 200 });

    const resolved = resolveListingStorefrontAddons(
      [{ addonSku: IRONWOOD_ACCENTS_ADDON_SKU, enabled: true }],
      [ironwoodCatalog],
      { globalSku: TAYLOR_CHAIR_WITH_ARMS_SKU },
    );
    expect(resolved).toHaveLength(1);
    expect(resolved[0]!.priceDelta).toBe(200);
    expect(resolved[0]!.unitPrice).toBe(100);
    expect(resolved[0]!.qty).toBe(2);
    expect(resolved[0]!.pricingMode).toBe("per_arm");
  });

  it("excludes armless Taylor from Ironwood arm pricing", () => {
    expect(armCountForAddonPricing(TAYLOR_CHAIR_ARMLESS_SKU)).toBe(0);
    expect(
      productSupportsIronwoodAccents(TAYLOR_CHAIR_ARMLESS_SKU, "Taylor Chair (Dining Height)"),
    ).toBe(false);

    const priced = computeAddonLinePrice({
      unitPrice: IRONWOOD_ACCENTS_UNIT_PRICE_USD,
      pricingMode: "per_arm",
      armCount: armCountForAddonPricing(TAYLOR_CHAIR_ARMLESS_SKU),
    });
    expect(priced.priceDelta).toBe(0);
    expect(priced.qty).toBe(0);
  });
});

describe("Mia catalog — Bravada Ottoman 22×30 weight", () => {
  it("heuristic weight for FIN-BRV-OTT-22X30 is realistic (not ~70 lbs)", () => {
    const result = estimateHeuristicLogistics("FIN-BRV-OTT-22X30");
    expect(result.status).toBe("ready");
    if (result.status !== "ready") throw new Error("expected ready");
    expect(result.estimate.weightLb).toBeLessThan(50);
    expect(result.estimate.weightLb).toBeGreaterThan(25);
    expect(result.estimate.breakdown.packaging).toBeLessThanOrEqual(12);
    // Double-tare path that produced Mia's 70: rounded heuristic + unitPackagingTare must stay < 70.
    const rounded = Math.round(result.estimate.weightLb);
    const doubleTareTrap = rounded + unitPackagingTareLb(rounded);
    expect(doubleTareTrap).toBeLessThan(70);
  });

  it("builtin + migration ship profile pin 22×30 at 40 lb", () => {
    expect(lookupBuiltinShipProfile("FIN-BRV-OTT-22X30")?.weightLb).toBe(40);
    expect(lookupBuiltinShipProfile("FIN-BRV-OTT-30X22")?.weightLb).toBe(40);
    expect(BUILTIN_SHIP_PROFILES["FIN-BRV-OTT-22X30"]!.weightLb).not.toBe(70);

    const sql = read("src/server/db/migrations/0072_mia_lumbar_ironwood_ottoman_weight.sql");
    expect(sql).toContain("FIN-BRV-OTT-22X30");
    expect(sql).toMatch(/weight_lb[\s\S]*40/);
  });

  it("portal ship weight overrides legacy FGC / heuristic via preferShipOverLegacyDim", () => {
    expect(preferShipOverLegacyDim("70 lbs", "40")).toBe("40");
    expect(preferShipOverLegacyDim("70 lbs", 40)).toBe("40");
    expect(preferShipOverLegacyDim("62", null)).toBe("62");
    expect(preferShipOverLegacyDim(null, "38.5")).toBe("38.5");

    // Phase 0d: the roster resolves net dims via resolveRosterNetDims, which keeps an
    // operator-entered ship weight winning over stale legacy FGC text.
    expect(
      resolveRosterNetDims({
        legacyWeight: "70 lbs",
        shipWeightLb: "40",
        shipLengthIn: "34",
        shipWidthIn: "26",
        shipHeightIn: "20",
        overallWidthIn: 22,
        overallDepthIn: 30,
        overallHeightIn: 16,
        freightAutoDerived: false,
        globalSku: "FIN-BRV-OTT-22X30",
      }).weight,
    ).toBe("40");
    const actions = read("src/app/embed/admin/master-catalog/actions.ts");
    expect(actions).toContain("resolveRosterNetDims");
    expect(actions).toContain("freightSet.freight_auto_derived = false");
    expect(actions).toContain("freightManuallySet");
  });

  it("deriveFreightFromBuildDims still adds unit tare once from true net (not 70 for 22×30 net)", () => {
    const derived = deriveFreightFromBuildDims({
      overallWidthIn: 22,
      overallDepthIn: 30,
      overallHeightIn: 16,
      netWeightLbs: 29,
    });
    expect(derived.weightLb).toBe(29 + unitPackagingTareLb(29));
    expect(derived.weightLb).toBeLessThan(45);
    expect(derived.freightAutoDerived).toBe(true);
  });

  it("dynamic weight recalc updates when unlocked; preserves + offers snap-back when locked", () => {
    const unlocked = recalculateFreightFromBuildDimensions({
      overallWidthIn: 22,
      overallDepthIn: 30,
      overallHeightIn: 16,
      netWeightLbs: 29,
      weightLocked: false,
      currentWeightLb: 99,
    });
    expect(unlocked).not.toBeNull();
    expect(unlocked!.weightLb).toBe(29 + unitPackagingTareLb(29));
    expect(unlocked!.weightPreserved).toBe(false);
    expect(unlocked!.canRecalculateWeight).toBe(false);
    expect(unlocked!.freightAutoDerived).toBe(true);

    const locked = recalculateFreightFromBuildDimensions({
      overallWidthIn: 22,
      overallDepthIn: 30,
      overallHeightIn: 16,
      netWeightLbs: 29,
      weightLocked: true,
      currentWeightLb: 55,
    });
    expect(locked!.weightLb).toBe(55);
    expect(locked!.calculatedWeightLb).toBe(29 + unitPackagingTareLb(29));
    expect(locked!.weightPreserved).toBe(true);
    expect(locked!.canRecalculateWeight).toBe(true);

    const snapped = recalculateFreightFromBuildDimensions({
      overallWidthIn: 22,
      overallDepthIn: 30,
      overallHeightIn: 16,
      netWeightLbs: 29,
      weightLocked: true,
      currentWeightLb: 55,
      forceRecalculateWeight: true,
    });
    expect(snapped!.weightLb).toBe(29 + unitPackagingTareLb(29));
    expect(snapped!.freightAutoDerived).toBe(true);

    expect(isFreightWeightOperatorLocked(["freight_weight_lb"])).toBe(true);
    expect(isFreightWeightOperatorLocked(["subheader_text"])).toBe(false);
    expect(
      resolveWeightAfterDimensionUpdate({
        operatorLockedFields: ["freight_weight_lb"],
        netWeightLbs: 29,
        overallWidthIn: 22,
        overallDepthIn: 30,
        overallHeightIn: 16,
        currentWeightLb: 55,
      }),
    ).toBe(55);
    expect(
      resolveWeightAfterDimensionUpdate({
        operatorLockedFields: [],
        netWeightLbs: 29,
        overallWidthIn: 22,
        overallDepthIn: 30,
        overallHeightIn: 16,
        currentWeightLb: 55,
      }),
    ).toBe(29 + unitPackagingTareLb(29));

    const drawer = read(
      "src/app/embed/admin/master-catalog/ecommerce/PortalProductDrawer.tsx",
    );
    expect(drawer).toContain("Recalculate from Dimensions");
    expect(drawer).toContain("portal-drawer-recalc-weight");
    expect(drawer).toContain("portal-drawer-weight-locked-pill");
    expect(drawer).toContain("recalculateFreightFromBuildDimensions");
    expect(drawer).toContain("forceRecalculateWeight");
    // Freight packaging L×W×H edits keep auto-weight live unless locked.
    expect(drawer).toContain('touchedRef.current.has("lengthIn")');
    expect(drawer).toContain("freightDimTouched");
    expect(drawer).toContain("if (!weightManuallyLocked)");
  });
});

describe("migration 0072 file present", () => {
  it("exists on disk", () => {
    expect(
      existsSync(join(ROOT, "src/server/db/migrations/0072_mia_lumbar_ironwood_ottoman_weight.sql")),
    ).toBe(true);
  });
});

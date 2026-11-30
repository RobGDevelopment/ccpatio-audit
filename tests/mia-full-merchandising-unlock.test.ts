import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  canAccessEcommercePortal,
  canEditCatalogMerchandising,
  canEditWooInfrastructureSecrets,
} from "@/server/ecommerce/ecommerce-32-finish-roster";
import {
  detectsImmutableSkuMutation,
  portalBuildDimLockKeys,
  portalMerchandisingLockKeys,
  recalculateFreightFromBuildDimensions,
  resolveAuthoritativeFreightWeightLb,
  serializeEditableAddonForFeed,
  stripImmutableSkuFields,
} from "@/server/ecommerce/portal-merchandising";
import { preferShipOverLegacyDim } from "@/server/ecommerce/build-dims";
import {
  IRONWOOD_ACCENTS_ADDON_SKU,
  resolveListingStorefrontAddons,
  serializeAddonsForWooFeed,
  type StorefrontAddonView,
} from "@/server/ecommerce/storefront-addons";

const ROOT = process.cwd();

function read(rel: string) {
  return readFileSync(join(ROOT, rel), "utf8");
}

const ironwood: StorefrontAddonView = {
  addonSku: IRONWOOD_ACCENTS_ADDON_SKU,
  displayName: "Ironwood Accents — Mia Edit",
  description: "Custom helper text for Ironwood",
  priceDelta: 100,
  pricingMode: "per_arm",
  applicableArchetypes: ["seating", "dining"],
  katanaVariantId: null,
  katanaMatchedSku: IRONWOOD_ACCENTS_ADDON_SKU,
  katanaMatchedName: null,
  imageUrl: null,
  isActive: true,
  sortOrder: 70,
  updatedAt: new Date(0).toISOString(),
};

describe("catalog editor role access", () => {
  it("grants Mia / Kian / Rob / embed merchandising edits", () => {
    expect(
      canEditCatalogMerchandising({ email: "mia@ccpatio.com", role: "Designer" }),
    ).toBe(true);
    expect(canEditCatalogMerchandising({ email: "kian@ccpatio.com" })).toBe(true);
    expect(canEditCatalogMerchandising({ email: "rjg.cal@gmail.com" })).toBe(true);
    expect(
      canEditCatalogMerchandising({
        email: "ghl-embed@ccpatio.com",
        embedSession: true,
      }),
    ).toBe(true);
    expect(canEditCatalogMerchandising({ partnerSession: true })).toBe(true);
    expect(
      canEditCatalogMerchandising({ email: "ops@ccpatio.com", role: "Ops_Manager" }),
    ).toBe(false);
    expect(canAccessEcommercePortal({ email: "mia@ccpatio.com" })).toBe(true);
  });

  it("keeps Woo REST secrets internal-operator-only", () => {
    expect(canEditWooInfrastructureSecrets({ partnerSession: false })).toBe(true);
    expect(canEditWooInfrastructureSecrets({ partnerSession: true })).toBe(false);

    const actions = read("src/app/embed/admin/master-catalog/actions.ts");
    expect(actions).toContain("canEditWooInfrastructureSecrets");
    expect(actions).toContain("canEditCatalogMerchandising");
    expect(actions).toMatch(
      /Only CC Patio internal operators can update WooCommerce REST credentials/,
    );
  });
});

describe("SKU immutability", () => {
  it("strips identity keys from portal patches", () => {
    const cleaned = stripImmutableSkuFields({
      storefrontTitle: "Bravada Ottoman",
      sku: "HACK-ME",
      parentSku: "HACK-PARENT",
      katana_variant_id: 999,
      katanaVariantId: 999,
      weightLb: "40",
    });
    expect(cleaned).toEqual({
      storefrontTitle: "Bravada Ottoman",
      weightLb: "40",
    });
    expect("sku" in cleaned).toBe(false);
    expect("katana_variant_id" in cleaned).toBe(false);
  });

  it("detects add-on SKU rename attempts", () => {
    expect(
      detectsImmutableSkuMutation({
        existingSku: IRONWOOD_ACCENTS_ADDON_SKU,
        attemptedSku: "ADD-IRN-ACC",
      }),
    ).toBe(true);
    expect(
      detectsImmutableSkuMutation({
        existingSku: IRONWOOD_ACCENTS_ADDON_SKU,
        attemptedSku: IRONWOOD_ACCENTS_ADDON_SKU,
      }),
    ).toBe(false);
  });

  it("portal drawer + add-on editor keep SKUs read-only", () => {
    const drawer = read(
      "src/app/embed/admin/master-catalog/ecommerce/PortalProductDrawer.tsx",
    );
    const portal = read(
      "src/app/embed/admin/master-catalog/ecommerce/EcommerceCertificationPortal.tsx",
    );
    const actions = read("src/app/embed/admin/master-catalog/actions.ts");

    expect(drawer).toContain("Read-Only Locked SKUs");
    expect(drawer).toContain("expectedAddonSku");
    expect(portal).toContain("expectedAddonSku");
    expect(portal).toContain("Add-on SKU is immutable");
    expect(actions).toContain("Add-on SKUs are immutable");
    expect(actions).not.toMatch(
      /\.set\(\{[^}]*global_sku:\s*safeInput\.parentSku/,
    );
  });
});

describe("portal overrides beat heuristics", () => {
  it("locks copy + freight fields on save", () => {
    expect(
      portalMerchandisingLockKeys({
        title: true,
        description: true,
        shortDescription: true,
        subheaderText: true,
        freight: true,
      }),
    ).toEqual(
      expect.arrayContaining([
        "storefront_display_title",
        "marketing_description",
        "seo_description",
        "subheader_text",
        "freight_weight_lb",
        "freight_stackable",
      ]),
    );
    expect(
      portalMerchandisingLockKeys({
        freightWeight: true,
        freightDims: true,
      }),
    ).toEqual(
      expect.arrayContaining([
        "freight_weight_lb",
        "freight_length_in",
        "freight_width_in",
        "freight_height_in",
      ]),
    );
    expect(
      portalBuildDimLockKeys({ netWeight: true, overallDims: true }),
    ).toEqual(
      expect.arrayContaining(["net_weight_lbs", "weight", "overall_width_in"]),
    );

    const actions = read("src/app/embed/admin/master-catalog/actions.ts");
    expect(actions).toContain("portalMerchandisingLockKeys");
    expect(actions).toContain("freightSet.freight_auto_derived = false");
    expect(actions).toContain("weightOperatorLocked");
    expect(actions).toContain("recalculateFreightFromBuildDimensions");
    expect(actions).toContain("stackable");
    expect(actions).toContain("seo_description");

    const unlocked = recalculateFreightFromBuildDimensions({
      overallWidthIn: 42,
      overallDepthIn: 22,
      overallHeightIn: 30,
      netWeightLbs: 50,
      weightLocked: false,
    });
    expect(unlocked?.freightAutoDerived).toBe(true);
    expect(unlocked?.weightLb).toBeGreaterThan(50);

    // Locked weight is preserved across dim changes; snap-back unlocks formula.
    const locked = recalculateFreightFromBuildDimensions({
      overallWidthIn: 42,
      overallDepthIn: 22,
      overallHeightIn: 30,
      netWeightLbs: 50,
      weightLocked: true,
      currentWeightLb: 77,
    });
    expect(locked?.weightLb).toBe(77);
    expect(locked?.canRecalculateWeight).toBe(true);
    expect(locked?.weightPreserved).toBe(true);
    const forced = recalculateFreightFromBuildDimensions({
      overallWidthIn: 42,
      overallDepthIn: 22,
      overallHeightIn: 30,
      netWeightLbs: 50,
      weightLocked: true,
      currentWeightLb: 77,
      forceRecalculateWeight: true,
    });
    expect(forced?.weightLb).toBe(unlocked?.weightLb);
    expect(forced?.freightAutoDerived).toBe(true);

    const drawer = read(
      "src/app/embed/admin/master-catalog/ecommerce/PortalProductDrawer.tsx",
    );
    expect(drawer).toContain("Recalculate from Dimensions");
    expect(drawer).toContain("freightDimTouched");
  });

  it("authoritative portal ship weight beats ~70 lb heuristic fallback", () => {
    expect(
      resolveAuthoritativeFreightWeightLb({
        portalShipWeightLb: 40,
        freightAutoDerived: false,
        legacyFgcWeightLb: 62,
        heuristicWeightLb: 70,
      }),
    ).toBe(40);
    expect(
      resolveAuthoritativeFreightWeightLb({
        portalShipWeightLb: null,
        legacyFgcWeightLb: "38",
        heuristicWeightLb: 70,
      }),
    ).toBe(38);
    expect(preferShipOverLegacyDim("70 lbs", "40")).toBe("40");

    const feed = read("src/server/ecommerce/woo-pull-feed.ts");
    expect(feed).toContain("resolveAuthoritativeFreightWeightLb");
    expect(feed).toContain("serializeEditableAddonForFeed");
  });

  it("serializes edited add-on labels/descriptions/prices for Woo feed", () => {
    const edited = serializeEditableAddonForFeed({
      addonSku: IRONWOOD_ACCENTS_ADDON_SKU,
      displayName: "Ironwood Accents — Mia Edit",
      description: "Custom helper text for Ironwood",
      priceDelta: 125,
      pricingMode: "per_arm",
    });
    expect(edited).toEqual({
      addonSku: IRONWOOD_ACCENTS_ADDON_SKU,
      label: "Ironwood Accents — Mia Edit",
      description: "Custom helper text for Ironwood",
      priceDelta: 125,
      pricingMode: "per_arm",
      requiresDektonFinish: false,
    });

    const resolved = resolveListingStorefrontAddons(
      [{ addonSku: IRONWOOD_ACCENTS_ADDON_SKU, enabled: true, priceOverride: 200 }],
      [ironwood],
      { globalSku: "FIN-TAY-DIN-CHA-24X23" },
    );
    expect(resolved[0]?.label).toBe("Ironwood Accents — Mia Edit");
    expect(resolved[0]?.description).toBe("Custom helper text for Ironwood");
    expect(resolved[0]?.priceDelta).toBe(200);
    expect(resolved[0]?.addonSku).toBe(IRONWOOD_ACCENTS_ADDON_SKU);

    const feed = serializeAddonsForWooFeed(resolved);
    expect(feed[0]?.label).toContain("Ironwood");
    expect(feed[0]?.addonSku).toBe(IRONWOOD_ACCENTS_ADDON_SKU);
  });
});

describe("drawer exposes newly editable merchandising fields", () => {
  it("includes short description, stackability, and add-on copy editors", () => {
    const drawer = read(
      "src/app/embed/admin/master-catalog/ecommerce/PortalProductDrawer.tsx",
    );
    expect(drawer).toContain('data-testid="portal-drawer-short-description"');
    expect(drawer).toContain('data-testid="portal-drawer-stackable"');
    expect(drawer).toContain("portal-drawer-addon-name-");
    expect(drawer).toContain("portal-drawer-addon-desc-");
    expect(drawer).toContain("saveStorefrontAddonAction");
    expect(drawer).toContain("shortDescription");
    expect(drawer).toContain("stackable");
  });
});

import { describe, expect, it } from "vitest";
import {
  planGlbSiblingPropagation,
} from "@/server/ecommerce/glb-sibling-propagate-pure";
import {
  ARMS_ADDON_SKU,
  CASTERS_ADDON_SKU,
  IRONWOOD_FRAME_UPGRADE_ADDON_SKU,
  IRONWOOD_ACCENTS_ADDON_SKU,
  DEKTON_SIDEARM_UPGRADE_ADDON_SKU,
  FLY_TABLE_ADDON_SKU,
  SQUARE_PILLOW_17_ADDON_SKU,
  HEADREST_FABRIC_ADDON_SKU,
  compareStorefrontAddonSkus,
  resolveListingStorefrontAddons,
  serializeAddonsForWooFeed,
  storefrontAddonSortRank,
  topAddonMigrationCatalogViews,
  type AssignedAddonEntry,
  type ResolvedStorefrontAddon,
} from "@/server/ecommerce/storefront-addons";
import {
  buildLayoutPreviewDescriptorFromCatalogRow,
  buildLayoutPreviewProductDescriptor,
} from "@/server/ecommerce/storefront-layout-policy";

describe("PR #23 storefrontAddonSortRank", () => {
  it("ranks Arms → Ironwood → Casters → Dekton → Fly → pillows", () => {
    expect(storefrontAddonSortRank(ARMS_ADDON_SKU)).toBeLessThan(
      storefrontAddonSortRank(IRONWOOD_FRAME_UPGRADE_ADDON_SKU),
    );
    expect(storefrontAddonSortRank(IRONWOOD_FRAME_UPGRADE_ADDON_SKU)).toBeLessThan(
      storefrontAddonSortRank(CASTERS_ADDON_SKU),
    );
    expect(storefrontAddonSortRank(CASTERS_ADDON_SKU)).toBeLessThan(
      storefrontAddonSortRank(DEKTON_SIDEARM_UPGRADE_ADDON_SKU),
    );
    expect(storefrontAddonSortRank(DEKTON_SIDEARM_UPGRADE_ADDON_SKU)).toBeLessThan(
      storefrontAddonSortRank(FLY_TABLE_ADDON_SKU),
    );
    expect(storefrontAddonSortRank(FLY_TABLE_ADDON_SKU)).toBeLessThan(
      storefrontAddonSortRank(SQUARE_PILLOW_17_ADDON_SKU),
    );
    expect(storefrontAddonSortRank(IRONWOOD_ACCENTS_ADDON_SKU)).toBeGreaterThan(
      storefrontAddonSortRank(IRONWOOD_FRAME_UPGRADE_ADDON_SKU) - 2,
    );
  });

  it("topAddonMigrationCatalogViews sortOrder puts Arms before Ironwood", () => {
    const views = topAddonMigrationCatalogViews();
    const arms = views.find((v) => v.addonSku === ARMS_ADDON_SKU)!;
    const iron = views.find((v) => v.addonSku === IRONWOOD_FRAME_UPGRADE_ADDON_SKU)!;
    const casters = views.find((v) => v.addonSku === CASTERS_ADDON_SKU)!;
    expect(arms.sortOrder).toBeLessThan(iron.sortOrder);
    expect(iron.sortOrder).toBeLessThan(casters.sortOrder);
  });

  it("resolveListingStorefrontAddons + serializeAddonsForWooFeed sort deterministically and strip headrest", () => {
    const assigned: AssignedAddonEntry[] = [
      { addonSku: SQUARE_PILLOW_17_ADDON_SKU, enabled: true, priceOverride: null },
      { addonSku: CASTERS_ADDON_SKU, enabled: true, priceOverride: null },
      { addonSku: IRONWOOD_FRAME_UPGRADE_ADDON_SKU, enabled: true, priceOverride: null },
      { addonSku: ARMS_ADDON_SKU, enabled: true, priceOverride: null },
      { addonSku: HEADREST_FABRIC_ADDON_SKU, enabled: true, priceOverride: null },
      { addonSku: FLY_TABLE_ADDON_SKU, enabled: true, priceOverride: null },
    ];
    const resolved = resolveListingStorefrontAddons(
      assigned,
      topAddonMigrationCatalogViews(),
      { globalSku: "FIN-ESY-CHS-80X28" },
    );
    const skus = resolved.map((a) => a.addonSku);
    expect(skus.indexOf(ARMS_ADDON_SKU)).toBeLessThan(
      skus.indexOf(IRONWOOD_FRAME_UPGRADE_ADDON_SKU),
    );
    expect(skus.indexOf(IRONWOOD_FRAME_UPGRADE_ADDON_SKU)).toBeLessThan(
      skus.indexOf(CASTERS_ADDON_SKU),
    );
    expect(skus.indexOf(CASTERS_ADDON_SKU)).toBeLessThan(skus.indexOf(FLY_TABLE_ADDON_SKU));
    expect(skus.indexOf(FLY_TABLE_ADDON_SKU)).toBeLessThan(
      skus.indexOf(SQUARE_PILLOW_17_ADDON_SKU),
    );

    const feed = serializeAddonsForWooFeed(resolved as ResolvedStorefrontAddon[]);
    expect(feed.every((a) => a.addonSku !== HEADREST_FABRIC_ADDON_SKU)).toBe(true);
    const feedSkus = feed.map((a) => a.addonSku);
    const sorted = [...feedSkus].sort(compareStorefrontAddonSkus);
    expect(feedSkus).toEqual(sorted);
  });
});

describe("PR #23 GLB sibling propagation", () => {
  it("backfills NULL siblings including held is_active=false rows; never overwrites", () => {
    const patches = planGlbSiblingPropagation({
      rows: [
        {
          id: "1",
          wooProductId: "100",
          sku: "FIN-A-ACTIVE",
          model3dGlbUrl: "https://cdn.example/a.glb",
          isActive: true,
        },
        {
          id: "2",
          wooProductId: "100",
          sku: "FIN-A-HELD",
          model3dGlbUrl: null,
          isActive: false,
        },
        {
          id: "3",
          wooProductId: "100",
          sku: "FIN-A-BLANK",
          model3dGlbUrl: "  ",
          isActive: true,
        },
        {
          id: "4",
          wooProductId: "100",
          sku: "FIN-A-KEEP",
          model3dGlbUrl: "https://cdn.example/keep.glb",
          isActive: true,
        },
        {
          id: "5",
          wooProductId: "200",
          sku: "FIN-B",
          model3dGlbUrl: null,
          isActive: true,
        },
      ],
      vaultBySku: {
        "FIN-B": "https://cdn.example/vault-b.glb",
      },
    });

    expect(patches.map((p) => p.sku).sort()).toEqual(
      ["FIN-A-BLANK", "FIN-A-HELD", "FIN-B"].sort(),
    );
    expect(patches.find((p) => p.sku === "FIN-A-HELD")?.isActive).toBe(false);
    expect(patches.find((p) => p.sku === "FIN-A-BLANK")?.sourceUrl).toBe(
      "https://cdn.example/a.glb",
    );
    expect(patches.find((p) => p.sku === "FIN-B")?.sourceKind).toBe("vault");
    expect(patches.some((p) => p.sku === "FIN-A-KEEP")).toBe(false);
  });
});

describe("PR #23 Layout Preview headrest 16+4", () => {
  it("exposes 16 Sunbrella + 4 Ultraleather headrest swatches on chaise and forces coastalFrameNote null", () => {
    const desc = buildLayoutPreviewDescriptorFromCatalogRow({
      sku: "FIN-ESY-CHS-80X28",
      productName: "Easy Chaise Lounge",
      storefrontDisplayTitle: "Easy Chaise Lounge",
      aluminumMsrp: 4200,
      assignedAddons: [
        { addonSku: HEADREST_FABRIC_ADDON_SKU, enabled: true, priceOverride: 0 },
        { addonSku: ARMS_ADDON_SKU, enabled: true, priceOverride: 200 },
      ],
    });
    expect(desc.coastalFrameNote).toBeNull();
    expect(desc.headrestSwatches).not.toBeNull();
    expect(desc.headrestSwatches!.sunbrella).toHaveLength(16);
    expect(desc.headrestSwatches!.ultraleather).toHaveLength(4);
    expect(desc.addons.every((a) => a.addonSku !== HEADREST_FABRIC_ADDON_SKU)).toBe(
      true,
    );
    expect(desc.addons[0]?.addonSku).toBe(ARMS_ADDON_SKU);
  });

  it("featured club chair descriptor still builds with coastalFrameNote null", () => {
    const club = buildLayoutPreviewProductDescriptor("club_chair");
    expect(club.coastalFrameNote).toBeNull();
    expect(club.sunbrella.length).toBe(16);
    expect(club.ultraleather.length).toBe(4);
  });
});

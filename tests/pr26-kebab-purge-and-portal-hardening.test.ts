import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  classifyDemoGlbUrl,
  isDemoGlbUrl,
  resolveParentOutboundWooStatus,
  shouldPurgeListingDemoGlb,
} from "@/server/ecommerce/demo-glb-purge-pure";
import {
  evaluateParentWooPublishGate,
  isLaterOnlyFamily,
} from "@/server/ecommerce/woo-parent-publish-gate-pure";
import {
  canonicalizeStorefrontAddonSku,
  pillowAddonDedupeSlot,
  resolveListingStorefrontAddons,
  serializeAddonsForWooFeed,
  SQUARE_PILLOW_17_ADDON_SKU,
  compareStorefrontAddonSkus,
  ARMS_ADDON_SKU,
  IRONWOOD_FRAME_UPGRADE_ADDON_SKU,
  CASTERS_ADDON_SKU,
  type StorefrontAddonView,
} from "@/server/ecommerce/storefront-addons";
import {
  belongsOnStorefrontTab,
  isExcludedFromMiaStorefrontTabs,
  isFactorySubcomponentSku,
  isRawVendorFabricSku,
  isTestE2eCanarySku,
} from "@/server/ecommerce/storefront-tab-filter";
import {
  LIVE_WOO_HYDRATE_TIMEOUT_MS,
  LIVE_WOO_NOT_MAPPED,
  LIVE_WOO_UNAVAILABLE,
  resolveDrawerWooProductId,
  shapeLiveWooProductHydrate,
} from "@/server/ecommerce/drawer-live-woo-hydrate-pure";
import { filterByLaunchPhaseScope } from "@/server/ecommerce/launch-phase";

const root = process.cwd();
function read(rel: string): string {
  return fs.readFileSync(path.join(root, rel), "utf8");
}

describe("PR #26 demo GLB hash/filter", () => {
  it("flags plugin kebab / sample URL fragments", () => {
    expect(
      isDemoGlbUrl(
        "https://www.ccpatio.com/wp-content/plugins/woocommerce-product-3d-viewer/assets/models/kebab.glb",
      ),
    ).toBe(true);
    expect(
      classifyDemoGlbUrl(
        "https://cdn.example/uploads/shish-kebab-demo.glb",
      ).isDemo,
    ).toBe(true);
    expect(
      isDemoGlbUrl(
        "https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/cad-models/harvested/FIN-BRV-ARM-SOF-84X34/model.glb",
      ),
    ).toBe(false);
  });

  it("shouldPurgeListingDemoGlb nulls tiny / demo URLs only", () => {
    expect(
      shouldPurgeListingDemoGlb({
        model3dGlbUrl:
          "https://example.com/wp-content/plugins/wp-3d-viewer/assets/kebab.glb",
      }).shouldNull,
    ).toBe(true);
    expect(
      shouldPurgeListingDemoGlb({
        model3dGlbUrl:
          "https://nnvx.supabase.co/cad-models/harvested/FIN-BRV-ARM-SOF-84X34/model.glb",
        bytes: 473920,
      }).shouldNull,
    ).toBe(false);
    expect(
      shouldPurgeListingDemoGlb({
        model3dGlbUrl: "https://nnvx.supabase.co/x.glb",
        bytes: 1024,
      }).shouldNull,
    ).toBe(true);
  });
});

describe("PR #26 publish-gate later-only block", () => {
  it("blocks launch_phase=later families even with stale mia approved", () => {
    const rows = [
      {
        globalSku: "FIN-OCN-TAB-34X12",
        launchPhase: "later",
        isActive: false,
        miaApprovalStatus: "approved",
        miaPhase1ApprovedAttr: true,
        retailPrice: 500,
        netLengthIn: 34,
        netWidthIn: 12,
        netHeightIn: 18,
        heroImageUrl: "https://cdn.example/hero.jpg",
        variationLabel: '34" × 12"',
      },
    ];
    expect(isLaterOnlyFamily(rows)).toBe(true);
    const gate = evaluateParentWooPublishGate(rows);
    expect(gate.canPublish).toBe(false);
    expect(gate.phase1Rows).toHaveLength(0);
    expect(gate.blockReasons.some((r) => /later|Phase 2 Hold|Not in Phase 1/i.test(r))).toBe(
      true,
    );
    expect(
      resolveParentOutboundWooStatus({
        requestedStatus: "publish",
        canPublish: gate.canPublish,
        phase1RowCount: gate.phase1Rows.length,
      }),
    ).toBe("draft");
  });

  it("pushParentToWoo forces outbound status via resolveParentOutboundWooStatus", () => {
    const sync = read("src/server/woocommerce/woo-catalog-sync.ts");
    expect(sync).toContain("resolveParentOutboundWooStatus");
    const actions = read("src/app/embed/admin/master-catalog/actions.ts");
    expect(actions).toContain("publishGate.canPublish");
    expect(actions).toContain("publishGate.phase1Rows.length > 0");
  });
});

describe("PR #26 17x17 throw pillow dedupe", () => {
  const catalog: StorefrontAddonView[] = [
    {
      addonSku: SQUARE_PILLOW_17_ADDON_SKU,
      displayName: '17" × 17" Square Throw Pillow',
      description: "Medium square throw pillow.",
      priceDelta: 65,
      applicableArchetypes: ["seating"],
      katanaVariantId: null,
      katanaMatchedSku: null,
      katanaMatchedName: null,
      imageUrl: null,
      model3dGlbUrl: null,
      model3dUsdzUrl: null,
      isActive: true,
      sortOrder: 10,
      updatedAt: new Date(0).toISOString(),
    },
  ];

  it("aliases FIN-BRV-MIS-17 → canonical FIN-SQB-MIS-17X17", () => {
    expect(canonicalizeStorefrontAddonSku("FIN-BRV-MIS-17")).toBe(
      SQUARE_PILLOW_17_ADDON_SKU,
    );
    expect(pillowAddonDedupeSlot("FIN-BRV-MIS-17")).toBe("square_throw_17");
    expect(
      pillowAddonDedupeSlot("FIN-CAB-MIS-17X17", '17" × 17" Square Throw Pillow'),
    ).toBe("square_throw_17");
  });

  it("resolve + serialize never emit two 17x17 checkboxes", () => {
    const resolved = resolveListingStorefrontAddons(
      [
        { addonSku: "FIN-SQB-MIS-17X17", enabled: true },
        { addonSku: "FIN-BRV-MIS-17", enabled: true },
        { addonSku: "FIN-CAB-MIS-17X17", enabled: true },
      ],
      catalog,
      { globalSku: "FIN-BRV-ARM-SOF-72X34" },
    );
    expect(resolved).toHaveLength(1);
    expect(resolved[0]?.addonSku).toBe(SQUARE_PILLOW_17_ADDON_SKU);
    const feed = serializeAddonsForWooFeed(resolved);
    expect(feed).toHaveLength(1);
    expect(feed[0]?.label).toMatch(/17/);
  });
});

describe("PR #26 storefront tab exclusion", () => {
  it("excludes 3P-*, TEST-E2E-CANARY*, and factory sub-parts", () => {
    expect(isRawVendorFabricSku("3P-TJM-CHA-MIBSTER")).toBe(true);
    expect(isTestE2eCanarySku("TEST-E2E-CANARY-001")).toBe(true);
    expect(isFactorySubcomponentSku("FIN-BRV-SOF-72X34-FRAME")).toBe(true);
    expect(isFactorySubcomponentSku("FIN-OCN-CHA-TRAY-12")).toBe(true);
    expect(isExcludedFromMiaStorefrontTabs("3P-XHO-FAB-RED")).toBe(true);
    expect(isExcludedFromMiaStorefrontTabs("FIN-BRV-ARM-SOF-72X34")).toBe(false);
    expect(
      belongsOnStorefrontTab(
        { globalSku: "3P-TJM-CHA-MIBSTER", launchPhase: "later" },
        "phase_2",
      ),
    ).toBe(false);
    expect(
      belongsOnStorefrontTab(
        { globalSku: "3P-TJM-CHA-MIBSTER", launchPhase: "later" },
        "off_website",
      ),
    ).toBe(true);
  });

  it("filterByLaunchPhaseScope strips excluded SKUs from all scopes", () => {
    const rows = [
      { id: 1, globalSku: "FIN-BRV-ARM-SOF-72X34", launchPhase: "phase_1" },
      { id: 2, globalSku: "3P-TJM-CHA-MIBSTER", launchPhase: "later" },
      { id: 3, globalSku: "TEST-E2E-CANARY", launchPhase: "phase_1" },
      { id: 4, globalSku: "FIN-BRV-SOF-FRAME", launchPhase: "later" },
    ];
    expect(filterByLaunchPhaseScope(rows, "all_phases").map((r) => r.id)).toEqual([
      1,
    ]);
    expect(filterByLaunchPhaseScope(rows, "phase2_only").map((r) => r.id)).toEqual(
      [],
    );
  });
});

describe("PR #26 drawer LIVE WOO VALUE", () => {
  it("resolves woo id via sku_mappings fallback and clears loading", () => {
    expect(
      resolveDrawerWooProductId({
        listingWooProductId: null,
        skuMappingWooProductId: "27660",
      }),
    ).toBe(27660);
    expect(LIVE_WOO_HYDRATE_TIMEOUT_MS).toBe(8000);
    const loading = shapeLiveWooProductHydrate(null, { loading: true });
    expect(loading.loading).toBe(true);
    const empty = shapeLiveWooProductHydrate(null);
    expect(empty.loading).toBe(false);
    expect(empty.name).toBe(LIVE_WOO_NOT_MAPPED);
    expect(empty.status).toBe(LIVE_WOO_UNAVAILABLE);
  });

  it("ComparisonApprovalPanel + actions wire timeout / finally / sku_mappings", () => {
    const panel = read(
      "src/app/embed/admin/master-catalog/ecommerce/ComparisonApprovalPanel.tsx",
    );
    expect(panel).toContain("withLiveWooHydrateTimeout");
    expect(panel).toContain("LIVE_WOO_HYDRATE_TIMEOUT_MS");
    expect(panel).toContain("finally");
    const actions = read("src/app/embed/admin/master-catalog/actions.ts");
    expect(actions).toContain("resolveDrawerWooProductId");
    expect(actions).toContain("sku_mappings.woo_product_id");
    expect(actions).toContain("withLiveWooHydrateTimeout");
  });

  it("removes broken inline View 3D toggle; keeps Preview 3D modal CTA", () => {
    const preview = read(
      "src/app/embed/admin/master-catalog/ecommerce/CustomerStorefrontPreview.tsx",
    );
    expect(preview).not.toContain('data-testid="storefront-preview-3d-toggle"');
    expect(preview).not.toContain("View 3D");
    expect(preview).toContain("Preview 3D");
    expect(preview).toContain("selected?.model3dGlbUrl");
    expect(preview).toContain("model-viewer");
  });
});

describe("PR #26 addon sort Arms → Ironwood → Casters", () => {
  it("ranks Arms before Ironwood before Casters", () => {
    const skus = [
      CASTERS_ADDON_SKU,
      IRONWOOD_FRAME_UPGRADE_ADDON_SKU,
      ARMS_ADDON_SKU,
    ];
    const sorted = [...skus].sort(compareStorefrontAddonSkus);
    expect(sorted).toEqual([
      ARMS_ADDON_SKU,
      IRONWOOD_FRAME_UPGRADE_ADDON_SKU,
      CASTERS_ADDON_SKU,
    ]);
  });
});

describe("PR #26 plugin freeze + zero Woo writes", () => {
  it("does not touch woo-shipping-plugin-zip.php payload version constant path", () => {
    const zip = read("src/server/shipping/woo-shipping-plugin-zip.ts");
    expect(zip).toMatch(/1\.8\.10/);
  });
});

import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  ALL_WEBSITE_UPGRADES_MATCHED_NOTE,
  buildWebsiteUpgradeImportAssignments,
  parseWebsiteExtraFieldUpgrades,
  summarizeHubUpgradesAgainstWebsiteExtraFields,
} from "@/server/ecommerce/hub-woo-upgrade-matcher-pure";
import {
  ARMS_ADDON_SKU,
  CASTERS_ADDON_SKU,
  DEKTON_SIDEARM_UPGRADE_ADDON_SKU,
  DEKTON_SIDEARM_UPGRADE_DISPLAY_NAME,
  DEKTON_SIDEARM_UPGRADE_PRICE_USD,
  FLY_TABLE_ADDON_SKU,
  IRONWOOD_FRAME_UPGRADE_ADDON_SKU,
  IRONWOOD_FRAME_UPGRADE_DISPLAY_NAME,
  IRONWOOD_FRAME_UPGRADE_PRICE_USD,
  SMALL_LUMBAR_ADDON_SKU,
  SQUARE_PILLOW_23_ADDON_SKU,
  UMBRELLA_HOLDER_ADDON_SKU,
  WEATHER_PROOF_COVER_ADDON_SKU,
  addonRequiresDektonFinish,
  isOptInOnlyAddon,
  mergeAddonCatalogWithTopMigration,
  mintCustomAddonSku,
  standardCatalogUpgradeSeedRows,
  topAddonMigrationCatalogViews,
  type StorefrontAddonView,
} from "@/server/ecommerce/storefront-addons";
import {
  computeWooHubRowDiffs,
  type HubRowSnapshot,
  type WooProductSnapshot,
} from "@/server/ecommerce/woo-row-discrepancy";
import { formatHubWooExtraFieldsDisplay } from "@/server/ecommerce/hub-woo-child-variation-pure";
import {
  SMART_GUIDANCE_FORBIDDEN_JARGON,
  guidanceCopyContainsForbiddenJargon,
} from "@/server/ecommerce/hub-woo-smart-guidance";

function readSource(relPath: string): string {
  return fs.readFileSync(path.resolve(process.cwd(), relPath), "utf8");
}

function makeHub(overrides: Partial<HubRowSnapshot> = {}): HubRowSnapshot {
  return {
    id: "listing-test-1",
    globalSku: "FIN-BRV-DBL-CHS-58X79",
    wooSku: "FIN-BRV-DBL-CHS-58X79",
    productName: "Bravada Double Chaise Lounge",
    storefrontDisplayTitle: "Bravada Double Chaise Lounge",
    marketingDescription: "Outdoor double chaise lounge.",
    seoDescription: "Double chaise lounge.",
    subheaderText: '58" x 79" x 14" SH',
    slug: "bravada-double-chaise-lounge",
    aluminumMsrp: 4890,
    salePrice: null,
    imageUrl: "https://cdn.example.com/chaise.jpg",
    galleryImageUrls: [],
    model3dGlbUrl: null,
    model3dUsdzUrl: null,
    productVideoUrl: null,
    isWebVisible: true,
    syncToWoo: true,
    collectionLabel: "Bravada",
    drawingSection: "Loungers",
    operatorLockedFields: [],
    assignedAddons: [],
    ...overrides,
  };
}

function makeWoo(
  overrides: Partial<WooProductSnapshot> = {},
): WooProductSnapshot {
  return {
    wooProductId: 501,
    sku: "FIN-BRV-DBL-CHS-58X79",
    name: "Bravada Double Chaise Lounge",
    slug: "bravada-double-chaise-lounge",
    regularPrice: 4890,
    salePrice: null,
    description: "Outdoor double chaise lounge.",
    shortDescription: "Double chaise lounge.",
    subheaderText: '58" x 79" x 14" SH',
    imageUrl: "https://cdn.example.com/chaise.jpg",
    galleryImageUrls: [],
    stockStatus: "instock",
    categoriesSummary: "Chaise Lounges",
    attributesSummary: null,
    dimensionsSummary: null,
    glbUrl: null,
    usdzUrl: null,
    productVideoUrl: null,
    acfMetaSummary: null,
    productType: "simple",
    variations: [],
    ...overrides,
  };
}

describe("hub-woo-inline-addons-and-ironwood", () => {
  describe("1. Legacy website upgrade parser & Hub vs Website Extra Fields summary", () => {
    it("parses Ironwood ($200), Arm ($200), Casters ($200), and Fly tables ($480) from raw & formatted extra fields", () => {
      const rawSummary =
        "ironwood_price=200; arms_price=200; casters_price=200; fly_tables_price=480";
      const parsedRaw = parseWebsiteExtraFieldUpgrades(rawSummary);
      expect(parsedRaw.onlyUpgradePrices).toBe(true);
      expect(parsedRaw.upgrades.map((u) => [u.key, u.websitePrice])).toEqual([
        ["ironwood", 200],
        ["arm", 200],
        ["casters", 200],
        ["fly_table", 480],
      ]);

      const formattedSummary = [
        "Ironwood ($200)",
        "Arm ($200)",
        "Casters ($200)",
        "Fly tables ($480)",
      ].join("\n");
      const parsedFormatted = parseWebsiteExtraFieldUpgrades(formattedSummary);
      expect(parsedFormatted.onlyUpgradePrices).toBe(true);
      expect(
        parsedFormatted.upgrades.map((u) => [u.key, u.websitePrice]),
      ).toEqual([
        ["ironwood", 200],
        ["arm", 200],
        ["casters", 200],
        ["fly_table", 480],
      ]);

      // Umbrella holder & Dekton sidearm both detected cleanly; stone sidearm maps to
      // ADDON-DEKTON-SIDEARM and is never misclassified as generic Arm Upgrade.
      const withUmbrellaAndSidearm = parseWebsiteExtraFieldUpgrades(
        "umbrella_holder_price=90; dekton_sidearm_price=300; arms_price=200",
      );
      expect(
        withUmbrellaAndSidearm.upgrades.map((u) => [
          u.key,
          u.canonicalAddonSku,
          u.websitePrice,
        ]),
      ).toEqual([
        ["umbrella_holder", UMBRELLA_HOLDER_ADDON_SKU, 90],
        ["dekton_sidearm", DEKTON_SIDEARM_UPGRADE_ADDON_SKU, 300],
        ["arm", ARMS_ADDON_SKU, 200],
      ]);
      expect(withUmbrellaAndSidearm.onlyUpgradePrices).toBe(true);
    });

    it("renders actual Hub upgrades & missing upgrade lines instead of a static placeholder", () => {
      const rawSummary =
        "ironwood_price=200; arms_price=200; casters_price=200; fly_tables_price=480";

      const partialSummary = summarizeHubUpgradesAgainstWebsiteExtraFields(
        [
          {
            addonSku: IRONWOOD_FRAME_UPGRADE_ADDON_SKU,
            label: "Ironwood Frame Upgrade",
            priceDelta: 200,
          },
          {
            addonSku: CASTERS_ADDON_SKU,
            label: "Casters (Wheels)",
            priceDelta: 200,
          },
        ],
        rawSummary,
      );

      expect(partialSummary.hubDisplayText).toContain(
        "Ironwood Frame Upgrade in Hub: $200.00",
      );
      expect(partialSummary.hubDisplayText).toContain(
        "Casters in Hub: $200.00",
      );
      expect(partialSummary.hubDisplayText).toContain(
        "Not turned on in Hub yet: Arm Upgrade",
      );
      expect(partialSummary.hubDisplayText).toContain(
        "Not turned on in Hub yet: Fly Table",
      );
      expect(partialSummary.hubDisplayText).not.toContain("Managed in Hub");
      expect(partialSummary.allWebsiteUpgradesMatchedInHub).toBe(false);
      expect(partialSummary.statusNote).toBeNull();
      expect(partialSummary.missingInHub.map((m) => m.key)).toEqual([
        "arm",
        "fly_table",
      ]);
      expect(
        guidanceCopyContainsForbiddenJargon(partialSummary.hubDisplayText),
      ).toBeNull();

      // Formatter preserves multi-line Hub upgrade summary cleanly.
      const formattedHub = formatHubWooExtraFieldsDisplay(
        partialSummary.hubDisplayText,
        "hub",
      );
      expect(formattedHub.split("\n")).toHaveLength(4);
      expect(formattedHub).toContain("Ironwood Frame Upgrade in Hub: $200.00");
      expect(formattedHub).toContain("Not turned on in Hub yet: Fly Table");
    });

    it("marks Website Extra Fields matched with green status note when all upgrade-only fields are active in Hub at matching prices", () => {
      const rawSummary =
        "ironwood_price=200; arms_price=200; casters_price=200; fly_tables_price=480";
      const hub = makeHub({
        assignedAddons: [
          { addonSku: IRONWOOD_FRAME_UPGRADE_ADDON_SKU, enabled: true },
          { addonSku: ARMS_ADDON_SKU, enabled: true, priceOverride: 200 },
          { addonSku: CASTERS_ADDON_SKU, enabled: true, priceOverride: 200 },
          { addonSku: FLY_TABLE_ADDON_SKU, enabled: true, priceOverride: 480 },
        ],
      });
      const woo = makeWoo({ acfMetaSummary: rawSummary });

      const diff = computeWooHubRowDiffs({ hub, woo });
      const extraField = diff.fields.find(
        (f) => f.field === "acf_meta_summary",
      );
      expect(extraField).toBeDefined();
      expect(extraField?.differs).toBe(false);
      expect(String(extraField?.hubValue)).toContain(
        "Ironwood Frame Upgrade in Hub: $200.00",
      );
      expect(String(extraField?.hubValue)).toContain(
        "Arm Upgrade in Hub: $200.00",
      );
      expect(String(extraField?.hubValue)).toContain("Casters in Hub: $200.00");
      expect(String(extraField?.hubValue)).toContain(
        "Fly Table in Hub: $480.00",
      );
      expect(diff.extraFieldUpgradeSummary?.allWebsiteUpgradesMatchedInHub).toBe(
        true,
      );
      expect(diff.extraFieldUpgradeSummary?.statusNote).toBe(
        ALL_WEBSITE_UPGRADES_MATCHED_NOTE,
      );
    });
  });

  describe("2. Idempotent Ironwood Frame Upgrade ($200) catalog seeding & custom add-on minting", () => {
    it("includes Ironwood Frame Upgrade ($200) alongside Casters, Arms, Fly Table, and Umbrella Holder without duplicates", () => {
      const seedRows = standardCatalogUpgradeSeedRows();
      const skus = seedRows.map((r) => r.addon_sku);
      expect(new Set(skus).size).toBe(skus.length);
      expect(skus).toContain(IRONWOOD_FRAME_UPGRADE_ADDON_SKU);
      expect(skus).toContain(DEKTON_SIDEARM_UPGRADE_ADDON_SKU);
      expect(skus).toContain(ARMS_ADDON_SKU);
      expect(skus).toContain(CASTERS_ADDON_SKU);
      expect(skus).toContain(FLY_TABLE_ADDON_SKU);
      expect(skus).toContain(UMBRELLA_HOLDER_ADDON_SKU);

      const dektonSidearm = seedRows.find(
        (r) => r.addon_sku === DEKTON_SIDEARM_UPGRADE_ADDON_SKU,
      );
      expect(dektonSidearm).toMatchObject({
        addon_sku: "ADDON-DEKTON-SIDEARM",
        display_name: DEKTON_SIDEARM_UPGRADE_DISPLAY_NAME,
        price_delta: DEKTON_SIDEARM_UPGRADE_PRICE_USD.toFixed(2),
        pricing_mode: "flat",
        is_active: true,
      });
      expect(isOptInOnlyAddon(DEKTON_SIDEARM_UPGRADE_ADDON_SKU)).toBe(true);
      expect(addonRequiresDektonFinish(DEKTON_SIDEARM_UPGRADE_ADDON_SKU)).toBe(
        true,
      );

      const ironwood = seedRows.find(
        (r) => r.addon_sku === IRONWOOD_FRAME_UPGRADE_ADDON_SKU,
      );
      expect(ironwood).toMatchObject({
        addon_sku: "ADDON-IRONWOOD-UPGRADE",
        // PR #18 chaise flat checkbox label (verbatim Arms-contingent Ironwood).
        display_name: "Ironwood",
        price_delta: IRONWOOD_FRAME_UPGRADE_PRICE_USD.toFixed(2),
        pricing_mode: "flat",
        is_active: true,
      });

      // Merging existing DB Ironwood row never creates a duplicate entry.
      const existingDbRow: StorefrontAddonView = {
        addonSku: IRONWOOD_FRAME_UPGRADE_ADDON_SKU,
        displayName: "Ironwood Frame Upgrade",
        description: "DB authoritative row",
        priceDelta: 200,
        pricingMode: "flat",
        applicableArchetypes: ["seating", "lounger"],
        katanaVariantId: null,
        katanaMatchedSku: null,
        katanaMatchedName: null,
        imageUrl: null,
        isActive: true,
        sortOrder: 12,
        updatedAt: "2026-12-04T00:00:00.000Z",
      };
      const merged = mergeAddonCatalogWithTopMigration([existingDbRow]);
      const matches = merged.filter(
        (r) => r.addonSku === IRONWOOD_FRAME_UPGRADE_ADDON_SKU,
      );
      expect(matches).toHaveLength(1);
      expect(matches[0]?.description).toBe("DB authoritative row");

      // Idempotent conflict-ignore seeding implementation in server helper.
      const seedHelperSrc = readSource(
        "src/server/ecommerce/standard-catalog-upgrades.ts",
      );
      expect(seedHelperSrc).toContain("ensureStandardCatalogUpgradesSeeded");
      expect(seedHelperSrc).toContain(".onConflictDoNothing({");
      expect(seedHelperSrc).toContain(
        "target: ecommerce_storefront_addons.addon_sku",
      );

      // Unique custom SKU minting avoids collisions.
      const sku1 = mintCustomAddonSku("Quick-Dry Foam");
      const sku2 = mintCustomAddonSku("Quick-Dry Foam", new Set([sku1]));
      expect(sku1).toBe("ADDON-QUICK-DRY-FOAM");
      expect(sku2).toBe("ADDON-QUICK-DRY-FOAM-2");
    });
  });

  describe("3. 1-click Add Website Upgrades to Hub + inline Hub vs Woo modal wiring", () => {
    it("maps website upgrade prices into Hub assignments so re-diffing turns green in place", () => {
      const rawSummary =
        "ironwood_price=200; arms_price=200; casters_price=200; fly_tables_price=480";
      const catalog = topAddonMigrationCatalogViews();

      const plan = buildWebsiteUpgradeImportAssignments({
        currentAssignments: [],
        catalogAddons: catalog,
        parsedWebsiteExtraFields: rawSummary,
      });

      expect(plan.imported).toHaveLength(4);
      const bySku = new Map(
        plan.nextAssignments.map((entry) => [entry.addonSku, entry]),
      );
      expect(bySku.get(IRONWOOD_FRAME_UPGRADE_ADDON_SKU)).toEqual({
        addonSku: IRONWOOD_FRAME_UPGRADE_ADDON_SKU,
        enabled: true,
        priceOverride: null, // matches $200 catalog default cleanly
      });
      expect(bySku.get(ARMS_ADDON_SKU)).toEqual({
        addonSku: ARMS_ADDON_SKU,
        enabled: true,
        // Website $200 matches catalog ARMS_PRICE_USD — no override needed.
        priceOverride: null,
      });
      expect(bySku.get(CASTERS_ADDON_SKU)).toEqual({
        addonSku: CASTERS_ADDON_SKU,
        enabled: true,
        priceOverride: null, // matches $200 catalog default cleanly
      });
      expect(bySku.get(FLY_TABLE_ADDON_SKU)).toEqual({
        addonSku: FLY_TABLE_ADDON_SKU,
        enabled: true,
        priceOverride: 480, // overrides $500 catalog default to match website $480
      });

      // Applying those assignments to Hub flips Website Extra Fields to matched in place!
      const updatedDiff = computeWooHubRowDiffs({
        hub: makeHub({ assignedAddons: plan.nextAssignments }),
        woo: makeWoo({ acfMetaSummary: rawSummary }),
        catalogAddons: catalog,
      });
      const extraField = updatedDiff.fields.find(
        (f) => f.field === "acf_meta_summary",
      );
      expect(extraField?.differs).toBe(false);
      expect(
        updatedDiff.extraFieldUpgradeSummary?.allWebsiteUpgradesMatchedInHub,
      ).toBe(true);
      expect(updatedDiff.extraFieldUpgradeSummary?.statusNote).toBe(
        ALL_WEBSITE_UPGRADES_MATCHED_NOTE,
      );
    });

    it("parses & imports Dekton sidearm ($300) + Ironwood ($200), renders both in left hubValue, and resolves Live/Synced when studio lines match", () => {
      const formattedWebsiteLines = [
        "Dekton sidearm upgrade on website: $300.00",
        "Ironwood upgrade on website: $200.00",
      ].join("\n");
      const parsedFormatted = parseWebsiteExtraFieldUpgrades(
        formattedWebsiteLines,
      );
      expect(
        parsedFormatted.upgrades.map((u) => [
          u.key,
          u.canonicalAddonSku,
          u.websitePrice,
        ]),
      ).toEqual([
        ["dekton_sidearm", DEKTON_SIDEARM_UPGRADE_ADDON_SKU, 300],
        ["ironwood", IRONWOOD_FRAME_UPGRADE_ADDON_SKU, 200],
      ]);

      const catalog = topAddonMigrationCatalogViews();
      const existingChairAddons = [
        { addonSku: SQUARE_PILLOW_23_ADDON_SKU, enabled: true, priceOverride: 90 },
        { addonSku: SMALL_LUMBAR_ADDON_SKU, enabled: true, priceOverride: 85 },
        { addonSku: WEATHER_PROOF_COVER_ADDON_SKU, enabled: true, priceOverride: 250 },
      ];
      const wooFullExtras = [
        "acf_fabric_swatches_json=[set]",
        "acf_powder_swatches_json=[set]",
        "acf_dekton_swatches_json=[]",
        "acf_3d_model_glb_url=https://cdn.example.com/chair.glb",
        "acf_3d_model_usdz_url=https://cdn.example.com/chair.usdz",
        "_ccpatio_addons_json=[set]",
        "_ccpatio_surface_profile=Cushion + Frame",
        "ironwood_price=200",
        "dekton_sidearm_price=300",
      ].join("; ");

      const plan = buildWebsiteUpgradeImportAssignments({
        currentAssignments: existingChairAddons,
        catalogAddons: catalog,
        parsedWebsiteExtraFields: wooFullExtras,
      });
      expect(plan.imported.map((i) => [i.addonSku, i.price])).toEqual([
        [IRONWOOD_FRAME_UPGRADE_ADDON_SKU, 200],
        [DEKTON_SIDEARM_UPGRADE_ADDON_SKU, 300],
      ]);

      const hub = makeHub({
        globalSku: "FIN-BRV-CLB-CHA-34X38",
        wooSku: "FIN-BRV-CLB-CHA-34X38",
        productName: "Bravada Club Chair",
        storefrontDisplayTitle: "Bravada Club Chair",
        model3dGlbUrl: "https://cdn.example.com/chair.glb",
        model3dUsdzUrl: "https://cdn.example.com/chair.usdz",
        assignedAddons: plan.nextAssignments,
      });
      const woo = makeWoo({
        sku: "FIN-BRV-CLB-CHA-34X38",
        name: "Bravada Club Chair",
        glbUrl: "https://cdn.example.com/chair.glb",
        usdzUrl: "https://cdn.example.com/chair.usdz",
        acfMetaSummary: wooFullExtras,
      });

      const updatedDiff = computeWooHubRowDiffs({
        hub,
        woo,
        catalogAddons: catalog,
      });
      const extraField = updatedDiff.fields.find(
        (f) => f.field === "acf_meta_summary",
      );
      expect(extraField).toBeDefined();
      const leftText = String(extraField?.hubValue ?? "");
      // Both imported upgrades AND existing pillow/cover add-ons appear with $ prices.
      expect(leftText).toContain("Ironwood Frame Upgrade in Hub: $200.00");
      expect(leftText).toContain("Dekton Sidearm Upgrade in Hub: $300.00");
      expect(leftText).toContain('23" × 23" Square Throw Pillow in Hub: $90.00');
      expect(leftText).toContain('12" × 22" Lumbar Throw Pillow in Hub: $85.00');
      expect(leftText).toContain(
        "All-Weather Protective Furniture Cover in Hub: $250.00",
      );
      // Mirrored studio status lines resolve Website Extra Fields to Live / Synced.
      expect(leftText).toContain("Fabric color swatches in Hub: Configured");
      expect(leftText).toContain("Frame color swatches in Hub: Configured");
      expect(leftText).toContain("Stone top color swatches in Hub: Configured");
      expect(leftText).toContain("3D preview in Hub Studio: Staged (Ready)");
      expect(leftText).toContain(
        "Phone AR preview in Hub Studio: Staged (Ready)",
      );
      expect(extraField?.differs).toBe(false);
      expect(
        updatedDiff.extraFieldUpgradeSummary?.allExtraFieldsMatchedInHub,
      ).toBe(true);
      expect(guidanceCopyContainsForbiddenJargon(leftText)).toBeNull();
    });

    it("wires viewport-centered z-[80] overlay drawer, always-open Edit Hub Add-Ons buttons, unobstructed Edit Full Product, and server actions", () => {
      const actionsSrc = readSource(
        "src/app/embed/admin/master-catalog/ecommerce/actions.ts",
      );
      expect(actionsSrc).toContain(
        "export async function loadProductHubAddonsForModalAction",
      );
      expect(actionsSrc).toContain(
        "export async function saveProductHubAddonsFromModalAction",
      );
      expect(actionsSrc).toContain(
        "export async function createCatalogAddonFromModalAction",
      );
      expect(actionsSrc).toContain(
        "export async function importWebsiteUpgradesToHubAction",
      );
      expect(actionsSrc).toContain("assignedAddonsOverride: normalized");

      const viewsSrc = readSource(
        "src/app/embed/admin/master-catalog/ecommerce/Phase1PortalViews.tsx",
      );
      expect(viewsSrc).toContain("HubWooInlineAddonsModalPanel");
      expect(viewsSrc).toContain("{ ssr: false }");
      expect(viewsSrc).toContain("hub-woo-open-inline-addons-");
      expect(viewsSrc).toContain("hub-woo-open-product-drawer-");
      expect(viewsSrc).toContain("Edit Hub Add-Ons");
      expect(viewsSrc).toContain("Edit Full Product in Hub");
      expect(viewsSrc).toContain("Add Website Upgrades to Hub");
      expect(viewsSrc).toContain("hub-woo-upgrades-matched-");
      expect(viewsSrc).toContain("hub-woo-card-edit-addons-");
      expect(viewsSrc).toContain("hub-woo-import-website-upgrades-");
      // Never toggle closed from any Edit Hub Add-Ons button — always open overlay.
      expect(viewsSrc).not.toContain("setInlineAddonsOpen((prev) => !prev)");
      // Hub vs Woo backdrop sits below PortalProductDrawer (z-50) and closes before opening drawer.
      expect(viewsSrc).toContain("fixed inset-0 z-[45]");
      const drawerSrc = readSource(
        "src/app/embed/admin/master-catalog/ecommerce/PortalProductDrawer.tsx",
      );
      expect(drawerSrc).toContain("fixed inset-0 z-50");

      const panelSrc = readSource(
        "src/components/ecommerce/HubWooInlineAddonsModalPanel.tsx",
      );
      expect(panelSrc).toContain(
        "fixed inset-0 z-[80] flex items-center justify-center bg-slate-900/45 p-4",
      );
      expect(panelSrc).toContain("max-h-[82vh]");
      expect(panelSrc).toContain("overflow-y-auto");
      expect(panelSrc).toContain('event.key === "Escape"');
      expect(panelSrc).toContain("panelRef.current?.focus()");
      expect(panelSrc).toContain("Save Add-Ons in Hub");
      expect(panelSrc).toContain("Saved in Hub — ready to sync to website");
      expect(panelSrc).toContain(
        "Also apply these add-on selections to all sizes in this product",
      );
      expect(panelSrc).toContain("New Upgrade Option");
      expect(panelSrc).toContain("onDiscrepancyUpdated(res.discrepancy");
      // Never auto-closes the Hub vs Woo modal on save.
      expect(panelSrc).not.toContain("onClose();\n    if (res.discrepancy)");

      // Zero forbidden developer jargon in user-visible inline panel copy.
      const jsxTextStrings = panelSrc.match(/>([^<>{}]+)</g) ?? [];
      for (const raw of jsxTextStrings) {
        const text = raw.slice(1, -1).trim();
        if (!text) continue;
        for (const term of SMART_GUIDANCE_FORBIDDEN_JARGON) {
          expect(text.toUpperCase()).not.toContain(term.toUpperCase());
        }
      }
    });
  });
});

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
  FLY_TABLE_ADDON_SKU,
  IRONWOOD_FRAME_UPGRADE_ADDON_SKU,
  IRONWOOD_FRAME_UPGRADE_DISPLAY_NAME,
  IRONWOOD_FRAME_UPGRADE_PRICE_USD,
  UMBRELLA_HOLDER_ADDON_SKU,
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

      // Umbrella holder also detected; stone sidearm is never misclassified as generic Arm Upgrade.
      const withUmbrellaAndSidearm = parseWebsiteExtraFieldUpgrades(
        "umbrella_holder_price=90; dekton_sidearm_price=250",
      );
      expect(withUmbrellaAndSidearm.upgrades.map((u) => u.key)).toEqual([
        "umbrella_holder",
      ]);
      expect(withUmbrellaAndSidearm.onlyUpgradePrices).toBe(false);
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
      expect(skus).toContain(ARMS_ADDON_SKU);
      expect(skus).toContain(CASTERS_ADDON_SKU);
      expect(skus).toContain(FLY_TABLE_ADDON_SKU);
      expect(skus).toContain(UMBRELLA_HOLDER_ADDON_SKU);

      const ironwood = seedRows.find(
        (r) => r.addon_sku === IRONWOOD_FRAME_UPGRADE_ADDON_SKU,
      );
      expect(ironwood).toMatchObject({
        addon_sku: "ADDON-IRONWOOD-UPGRADE",
        display_name: IRONWOOD_FRAME_UPGRADE_DISPLAY_NAME,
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
        priceOverride: 200, // overrides $180 catalog default to match website $200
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

    it("wires lazy inline panel, modal header quick-edit buttons, card buttons, and server actions without closing modal on save", () => {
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

      const panelSrc = readSource(
        "src/components/ecommerce/HubWooInlineAddonsModalPanel.tsx",
      );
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

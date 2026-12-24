import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  buildParentVariationDropdownOptions,
  HUB_WOO_ALL_VARIATIONS_SUMMARY,
  managedOnParentBadgeLabel,
  resolveFamilySyncAnchorSku,
  resolveHubWooChildVariationContext,
  rollupFamilySyncIsClean,
  shouldManageChildSyncOnParent,
} from "@/server/ecommerce/hub-woo-child-variation-pure";
import {
  canEditCatalogMerchandising,
} from "@/server/ecommerce/ecommerce-32-finish-roster";
import {
  computeWooHubRowDiffs,
  isActionableHubWooDiffField,
  normalizeHubWooCompareText,
  type HubRowSnapshot,
  type WooProductSnapshot,
} from "@/server/ecommerce/woo-row-discrepancy";

const ROOT = process.cwd();
function read(rel: string) {
  return readFileSync(join(ROOT, rel), "utf8");
}

const BRAVADA_SIMPLE: HubRowSnapshot = {
  id: "bravada-swivel",
  globalSku: "FIN-BRV-SWV-CHA-34X34",
  wooSku: "FIN-BRV-SWV-CHA-34X34",
  productName: 'Bravada Swivel Chair 34" × 34"',
  storefrontDisplayTitle: "Bravada Swivel Chair",
  marketingDescription: "Hub story",
  seoDescription: "Hub short",
  slug: "bravada-swivel-chair",
  aluminumMsrp: 2490,
  imageUrl: "https://cdn.example/bravada.jpg",
  galleryImageUrls: [],
  model3dGlbUrl: null,
  model3dUsdzUrl: null,
  isWebVisible: true,
  syncToWoo: true,
  collectionLabel: "Bravada",
  drawingSection: "Seating",
  overallWidthIn: 34,
  overallDepthIn: 34,
  overallHeightIn: 30,
  netWeightLbs: 45,
  operatorLockedFields: [],
  attributes: null,
};

const BRAVADA_WOO_SIMPLE: WooProductSnapshot = {
  wooProductId: 27630,
  sku: "FIN-BRV-SWV-CHA-34X34",
  name: "Bravada Swivel Chair",
  slug: "bravada-swivel-chair",
  regularPrice: 2490,
  description: "Hub story",
  shortDescription: "Hub short",
  // Phase 0c: the SEO summary compares against Rank Math meta, not short_description.
  seoDescription: "Hub short",
  imageUrl: "https://cdn.example/bravada.jpg",
  galleryImageUrls: [],
  stockStatus: "instock",
  categoriesSummary: "Outdoor Seating, Bravada Collection",
  attributesSummary: 'Size: 34" × 34"',
  dimensionsSummary: "L34×W34×H30 in · 45 lb",
  lengthIn: 34,
  widthIn: 34,
  heightIn: 30,
  weightLb: 45,
  glbUrl: null,
  usdzUrl: null,
  productType: "simple",
  variations: [],
  acfMetaSummary:
    "acf_fabric_swatches_json=[set]; acf_powder_swatches_json=[set]",
};

const OCEAN_PARENT: HubRowSnapshot = {
  id: "ocean-parent",
  globalSku: "FIN-OCN-SWV-CHA-34X34",
  wooSku: "FIN-OCN-SWV-CHA-34X34",
  productName: 'Ocean Swivel Chair 34" × 34"',
  storefrontDisplayTitle: "Ocean Swivel Chair",
  marketingDescription: "Ocean story",
  seoDescription: "Ocean short",
  slug: "ocean-swivel-chair",
  aluminumMsrp: 2690,
  imageUrl: "https://cdn.example/ocean.jpg",
  galleryImageUrls: [],
  model3dGlbUrl: null,
  model3dUsdzUrl: null,
  isWebVisible: true,
  syncToWoo: true,
  collectionLabel: "Ocean",
  drawingSection: "Seating",
  overallWidthIn: 34,
  overallDepthIn: 34,
  overallHeightIn: 31,
  operatorLockedFields: [],
  // Parent row must NOT set woo_size_variation_of / parent_key alone (that marks a child).
  attributes: null,
};

describe("parent-only-woo-sync-dropdown", () => {
  describe("true-green diff engine (simple product false positives)", () => {
    it("normalizes curly quotes / whitespace for Website Categories equality", () => {
      expect(
        normalizeHubWooCompareText('Seating · Bravada “Collection”'),
      ).toBe('Seating · Bravada "Collection"');
      expect(
        normalizeHubWooCompareText("Seating · Bravada \"Collection\""),
      ).toBe('Seating · Bravada "Collection"');
    });

    it("excludes read-only Website Extra Fields from diffCount / Out of Sync", () => {
      expect(isActionableHubWooDiffField("acf_meta_summary")).toBe(false);
      expect(
        isActionableHubWooDiffField("category_attributes", {
          defaultChoice: "accept_woo",
        }),
      ).toBe(false);
      expect(isActionableHubWooDiffField("storefront_display_title")).toBe(true);

      const diff = computeWooHubRowDiffs({
        hub: BRAVADA_SIMPLE,
        woo: BRAVADA_WOO_SIMPLE,
        hubVariations: [
          { sku: "FIN-BRV-SWV-CHA-34X34", sizeLabel: '34" × 34"' },
        ],
      });

      const acf = diff.fields.find((f) => f.field === "acf_meta_summary");
      expect(acf).toBeTruthy();
      // May still differ visually for operator context, but never traps red status.
      expect(diff.diffCount).toBe(0);
      expect(diff.showVariationDropdown).toBe(false);
      const sizes = diff.fields.find((f) => f.field === "variations");
      expect(sizes?.differs).toBe(false);
      expect(diff.variationDiffCount).toBe(0);
    });

    it("does not flag Product Sizes (Size Menu) dirty for Woo type=simple singletons", () => {
      const diff = computeWooHubRowDiffs({
        hub: {
          ...BRAVADA_SIMPLE,
          // Force a hub size label vs empty Woo menu case.
          storefrontDisplayTitle: "Bravada Swivel Chair",
        },
        woo: {
          ...BRAVADA_WOO_SIMPLE,
          variations: [],
          attributesSummary: null,
        },
        hubVariations: [
          { sku: "FIN-BRV-SWV-CHA-34X34", sizeLabel: '34" × 34"' },
        ],
      });
      expect(diff.fields.find((f) => f.field === "variations")?.differs).toBe(
        false,
      );
      expect(diff.diffCount).toBe(0);
    });

    it("marks Website Categories resolved for green badge when Use Website is the default", () => {
      const hubCats = {
        ...BRAVADA_SIMPLE,
        collectionLabel: "Bravada",
        drawingSection: "Seating",
      };
      const wooCats = {
        ...BRAVADA_WOO_SIMPLE,
        categoriesSummary: "Featured Products, Outdoor Seating",
        attributesSummary: null,
        acfMetaSummary: null,
      };
      const before = computeWooHubRowDiffs({
        hub: hubCats,
        woo: wooCats,
        hubVariations: [{ sku: hubCats.globalSku, sizeLabel: '34" × 34"' }],
      });
      const cats = before.fields.find((f) => f.field === "category_attributes");
      expect(cats?.defaultChoice).toBe("accept_woo");
      expect(cats?.differs).toBe(true);
      // Modal may still show the comparison; actionable Out of Sync ignores it.
      expect(
        before.fields
          .filter((f) => f.differs)
          .some((f) => f.field === "category_attributes"),
      ).toBe(true);
      expect(before.diffCount).toBe(0);

      // After operator intentionally keeps website categories, still clean.
      expect(
        isActionableHubWooDiffField("category_attributes", {
          defaultChoice: "accept_woo",
        }),
      ).toBe(false);
    });
  });

  describe("child Managed on Parent + family rollup", () => {
    it("suppresses child row sync in favor of parent-managed controls", () => {
      const ls = resolveHubWooChildVariationContext({
        globalSku: "FIN-BRV-COR-CHS-72X34-LS",
      });
      expect(shouldManageChildSyncOnParent(ls)).toBe(true);
      expect(managedOnParentBadgeLabel(ls.parentAnchorSku)).toContain(
        "FIN-BRV-COR-CHS-72X34",
      );
      expect(
        resolveFamilySyncAnchorSku({
          globalSku: "FIN-BRV-COR-CHS-72X34-LS",
        }),
      ).toBe("FIN-BRV-COR-CHS-72X34");
    });

    it("rolls up parent In Sync only when shared fields + variations match", () => {
      expect(
        rollupFamilySyncIsClean({
          parentActionableDiffCount: 0,
          variationDiffCount: 0,
        }),
      ).toBe(true);
      expect(
        rollupFamilySyncIsClean({
          parentActionableDiffCount: 0,
          variationDiffCount: 1,
        }),
      ).toBe(false);
      expect(
        rollupFamilySyncIsClean({
          parentActionableDiffCount: 2,
          variationDiffCount: 0,
          isChildVariation: true,
        }),
      ).toBe(true);
    });

    it("builds Size / Variation dropdown with All Variations Summary first", () => {
      const opts = buildParentVariationDropdownOptions([
        {
          hubSku: "FIN-OCN-SWV-CHA-34X34",
          wooSku: "FIN-OCN-SWV-CHA-34X34",
          hubSizeLabel: '34" × 34"',
          wooSizeLabel: '34" × 34"',
          status: "match",
          wooVariationId: 101,
        },
        {
          hubSku: "FIN-OCN-SWV-CHA-34X38",
          wooSku: "FIN-OCN-SWV-CHA-34X38",
          hubSizeLabel: '34" × 38"',
          wooSizeLabel: '34" × 38"',
          status: "changed",
          wooVariationId: 102,
        },
      ]);
      expect(opts[0]?.value).toBe(HUB_WOO_ALL_VARIATIONS_SUMMARY);
      expect(opts[0]?.label).toBe("All Variations Summary");
      expect(opts).toHaveLength(3);
      expect(opts[2]?.wooVariationId).toBe(102);
    });

    it("shows variation dropdown + rolled-up dirty status for multi-size variable families", () => {
      const diff = computeWooHubRowDiffs({
        hub: OCEAN_PARENT,
        woo: {
          wooProductId: 30812,
          sku: "FIN-OCN-SWV-CHA-34X34-PARENT",
          name: "Ocean Swivel Chair",
          slug: "ocean-swivel-chair",
          regularPrice: null,
          description: "Ocean story",
          shortDescription: "Ocean short",
          seoDescription: "Ocean short",
          imageUrl: "https://cdn.example/ocean.jpg",
          stockStatus: "instock",
          categoriesSummary: "Ocean",
          glbUrl: null,
          usdzUrl: null,
          productType: "variable",
          variations: [
            {
              id: 401,
              sku: "FIN-OCN-SWV-CHA-34X34",
              sizeLabel: '34" × 34"',
              regularPrice: 2690,
            },
            {
              id: 402,
              sku: "FIN-OCN-SWV-CHA-34X38",
              sizeLabel: '34" × 40"',
              regularPrice: 2790,
            },
          ],
        },
        hubVariations: [
          { sku: "FIN-OCN-SWV-CHA-34X34", sizeLabel: '34" × 34"' },
          { sku: "FIN-OCN-SWV-CHA-34X38", sizeLabel: '34" × 38"' },
        ],
      });
      expect(diff.showVariationDropdown).toBe(true);
      expect(diff.variationDropdownOptions[0]?.value).toBe(
        HUB_WOO_ALL_VARIATIONS_SUMMARY,
      );
      expect(diff.variationDiffCount).toBeGreaterThan(0);
      expect(diff.diffCount).toBeGreaterThan(0);
      expect(
        rollupFamilySyncIsClean({
          parentActionableDiffCount: diff.diffCount,
          variationDiffCount: diff.variationDiffCount,
        }),
      ).toBe(false);
    });
  });

  describe("wiring + RBAC regression", () => {
    it("wires Managed on Parent, variation dropdown, and family sync action", () => {
      const views = read(
        "src/app/embed/admin/master-catalog/ecommerce/Phase1PortalViews.tsx",
      );
      expect(views).toContain("Managed on Parent");
      expect(views).toContain("managed-on-parent-");
      expect(views).toContain("hub-woo-variation-select-");
      expect(views).toContain("resolveAndSyncHubWooFamilyAction");
      expect(views).toContain("HUB_WOO_ALL_VARIATIONS_SUMMARY");
      expect(views).toContain("shouldManageChildSyncOnParent");

      const actions = read(
        "src/app/embed/admin/master-catalog/ecommerce/actions.ts",
      );
      expect(actions).toContain("resolveAndSyncHubWooFamilyAction");
      expect(actions).toContain("resolveFamilySyncAnchorSku");
      expect(actions).toContain("canEditCatalogMerchandising");
      expect(actions).toContain("pushSkuToWoo");

      const sync = read("src/server/woocommerce/woo-catalog-sync.ts");
      expect(sync).toContain("/variations/batch");
    });

    it("keeps partner / SuperAdmin merchandising RBAC grants intact", () => {
      expect(canEditCatalogMerchandising({ partnerSession: true })).toBe(true);
      expect(canEditCatalogMerchandising({ email: "mia@ccpatio.com" })).toBe(
        true,
      );
      expect(
        canEditCatalogMerchandising({ email: "yardi@primeview.com" }),
      ).toBe(true);
      expect(
        canEditCatalogMerchandising({
          email: "ops@example.com",
          role: "Viewer",
        }),
      ).toBe(false);
    });
  });
});

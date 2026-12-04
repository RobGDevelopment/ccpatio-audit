import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  computeWooHubRowDiffs,
  planWooHubFieldApplies,
  type HubRowSnapshot,
  type WooProductSnapshot,
} from "@/server/ecommerce/woo-row-discrepancy";
import {
  assertGuidancePlainEnglish,
  buildHubWooSmartGuidance,
  guidanceCopyContainsForbiddenJargon,
} from "@/server/ecommerce/hub-woo-smart-guidance";
import {
  buildHubWooSyncFeedback,
  hubWooLiveSyncConfirmMessage,
  resolveCategorySyncProtection,
} from "@/server/ecommerce/hub-woo-child-variation-pure";
import {
  buildSurgicalWooPayload,
  type HubParentInput,
  type WooStoreUnits,
} from "@/server/woocommerce/woo-catalog-sync";

const ROOT = process.cwd();
function read(rel: string) {
  return readFileSync(join(ROOT, rel), "utf8");
}

const UNITS: WooStoreUnits = { weightUnit: "lb", dimensionUnit: "in" };

const HUB_SOFA: HubRowSnapshot = {
  id: "listing-1",
  globalSku: "FIN-BRV-ARM-SOF-72X34",
  wooSku: "FIN-BRV-ARM-SOF-72X34",
  productName: "Bravada Arm Sofa 72x34",
  storefrontDisplayTitle: "Bravada Arm Sofa",
  marketingDescription: "Hub product story",
  seoDescription: "Hub short blurb",
  slug: "bravada-arm-sofa",
  aluminumMsrp: 4290,
  imageUrl: "https://cdn.example/hub-sofa.jpg",
  model3dGlbUrl: null,
  model3dUsdzUrl: null,
  collectionLabel: "Bravada",
  drawingSection: "Seating",
  operatorLockedFields: [],
};

const WOO_SOFA: WooProductSnapshot = {
  wooProductId: 901,
  sku: "FIN-BRV-ARM-SOF-72X34",
  name: "Bravada Arm Sofa",
  slug: "bravada-arm-sofa",
  regularPrice: 4290,
  description: "Hub product story",
  shortDescription: "Hub short blurb",
  imageUrl: "https://cdn.example/hub-sofa.jpg",
  categoriesSummary: "Featured Products, Outdoor Seating, Bravada Collection",
  attributesSummary: 'Select Size: 72" × 34"',
  glbUrl: null,
  usdzUrl: null,
  productType: "simple",
};

function sampleParent(overrides: Partial<HubParentInput> = {}): HubParentInput {
  return {
    sku: "FIN-BRV-ARM-SOF-72X34",
    name: "Bravada Arm Sofa",
    status: "publish",
    productType: "simple",
    variations: [
      {
        sku: "FIN-BRV-ARM-SOF-72X34",
        regularPrice: "4290",
        weightLb: 80,
        lengthIn: 72,
        widthIn: 34,
        heightIn: 30,
      },
    ],
    ...overrides,
  };
}

describe("hub-woo-protect-website-categories", () => {
  describe("Hub vs Woo discrepancy defaults & protection helper", () => {
    it("defaults Website Categories & Options to Use Website (accept_woo) while keeping Price on Use Hub", () => {
      const diff = computeWooHubRowDiffs({ hub: HUB_SOFA, woo: WOO_SOFA });
      const cats = diff.fields.find((f) => f.field === "category_attributes");
      const price = diff.fields.find((f) => f.field === "aluminum_msrp");

      expect(cats).toBeDefined();
      expect(cats?.label).toBe("Website Categories & Options");
      expect(cats?.differs).toBe(true);
      expect(cats?.defaultChoice).toBe("accept_woo");
      expect(cats?.acceptAllowed).toBe(true);
      expect(cats?.ssotProtected).toBe(false);

      expect(price?.defaultChoice).toBe("keep_hub");
      expect(price?.ssotProtected).toBe(true);
    });

    it("keeping Website Categories & Options on Use Website never mutates Hub DB columns via planWooHubFieldApplies", () => {
      const diff = computeWooHubRowDiffs({ hub: HUB_SOFA, woo: WOO_SOFA });
      const planned = planWooHubFieldApplies({
        fields: diff.fields,
        choices: { category_attributes: "accept_woo" },
      });
      expect(
        planned.find((p) => p.field === "category_attributes"),
      ).toBeUndefined();
    });

    it("resolveCategorySyncProtection preserves website categories by default and only overrides on explicit keep_hub", () => {
      expect(resolveCategorySyncProtection(undefined)).toEqual({
        effectiveChoice: "accept_woo",
        preserveWebsiteCategories: true,
        overrideCategories: false,
      });
      expect(resolveCategorySyncProtection(null)).toEqual({
        effectiveChoice: "accept_woo",
        preserveWebsiteCategories: true,
        overrideCategories: false,
      });
      expect(resolveCategorySyncProtection("accept_woo")).toEqual({
        effectiveChoice: "accept_woo",
        preserveWebsiteCategories: true,
        overrideCategories: false,
      });
      expect(resolveCategorySyncProtection("keep_hub")).toEqual({
        effectiveChoice: "keep_hub",
        preserveWebsiteCategories: false,
        overrideCategories: true,
      });
    });
  });

  describe("plain-English guidance & warning copy", () => {
    it("recommends Website and warns that overwriting categories can hide products from featured and main catalog pages", () => {
      const g = buildHubWooSmartGuidance({
        field: "category_attributes",
        acceptAllowed: true,
        differs: true,
        hubValue: "Bravada · Seating",
        wooValue: "Featured Products, Outdoor Seating, Bravada Collection",
      });

      expect(g.plainLabel).toBe("Website Categories & Options");
      expect(g.recommended).toBe("woo");
      expect(g.recommendedBadge).toBe("Recommended: Website");
      expect(g.useWooDisabledReason).toBeNull();
      expect(g.warningBanner).toBeTruthy();
      expect(g.warningBanner!).toMatch(/featured pages/i);
      expect(g.warningBanner!).toMatch(/main catalog pages/i);
      expect(g.otherOptionConsequence).toMatch(/featured pages/i);
      expect(g.otherOptionConsequence).toMatch(/main catalog pages/i);
      assertGuidancePlainEnglish(g);
    });

    it("warns in confirmation dialog when operator explicitly overrides website categories", () => {
      expect(
        hubWooLiveSyncConfirmMessage({
          globalSku: HUB_SOFA.globalSku,
          isChildVariation: false,
          parentAnchorSku: null,
          liveWrite: false,
          overrideWebsiteCategories: false,
        }),
      ).toBeNull();

      const nonLiveWarn = hubWooLiveSyncConfirmMessage({
        globalSku: HUB_SOFA.globalSku,
        isChildVariation: false,
        parentAnchorSku: null,
        liveWrite: false,
        overrideWebsiteCategories: true,
      });
      expect(nonLiveWarn).toBeTruthy();
      expect(nonLiveWarn!).toMatch(/featured pages/i);
      expect(nonLiveWarn!).toMatch(/main catalog pages/i);
      expect(guidanceCopyContainsForbiddenJargon(nonLiveWarn!)).toBeNull();

      const liveWarn = hubWooLiveSyncConfirmMessage({
        globalSku: HUB_SOFA.globalSku,
        isChildVariation: false,
        parentAnchorSku: null,
        liveWrite: true,
        overrideWebsiteCategories: true,
      });
      expect(liveWarn).toBeTruthy();
      expect(liveWarn!).toMatch(/live website/i);
      expect(liveWarn!).toMatch(/featured pages/i);
      expect(guidanceCopyContainsForbiddenJargon(liveWarn!)).toBeNull();
    });

    it("includes plain-English category preservation confirmation in post-sync feedback", () => {
      const fb = buildHubWooSyncFeedback({
        globalSku: HUB_SOFA.globalSku,
        ok: true,
        appliedFields: [],
        pushed: true,
        dryRun: true,
        preservedWebsiteCategories: true,
      });
      expect(fb.tone).toBe("success");
      expect(fb.detail).toMatch(/Existing website categories were kept intact/i);
      expect(guidanceCopyContainsForbiddenJargon(fb.title)).toBeNull();
      expect(guidanceCopyContainsForbiddenJargon(fb.detail)).toBeNull();
    });
  });

  describe("WooCommerce push/sync category protection", () => {
    it("omits categories by default (Use Website / no explicit override) even if parent.categories is set", () => {
      const built = buildSurgicalWooPayload(
        sampleParent({
          categories: [{ id: 12, name: "Seating" }],
        }),
        UNITS,
      );
      expect(built.product).not.toHaveProperty("categories");
      expect(built.dryRunPreview.categoriesOmitted).toBe(true);

      const explicitFalse = buildSurgicalWooPayload(
        sampleParent({
          categories: [{ id: 12, name: "Seating" }],
        }),
        UNITS,
        { overrideCategories: false },
      );
      expect(explicitFalse.product).not.toHaveProperty("categories");
      expect(explicitFalse.dryRunPreview.categoriesOmitted).toBe(true);
    });

    it("emits categories ONLY when overrideCategories is explicitly true and non-empty categories exist", () => {
      const built = buildSurgicalWooPayload(
        sampleParent({
          categories: [
            { id: 12, name: "Seating" },
            { id: 34, name: "Bravada" },
          ],
        }),
        UNITS,
        { overrideCategories: true },
      );
      expect(built.product.categories).toEqual([{ id: 12 }, { id: 34 }]);
      expect(built.dryRunPreview.categoriesOmitted).toBe(false);
    });

    it("never emits an empty categories array even when overrideCategories is true", () => {
      const empty = buildSurgicalWooPayload(
        sampleParent({ categories: [] }),
        UNITS,
        { overrideCategories: true },
      );
      expect(empty.product).not.toHaveProperty("categories");
      expect(empty.dryRunPreview.categoriesOmitted).toBe(true);

      const omitted = buildSurgicalWooPayload(sampleParent(), UNITS, {
        overrideCategories: true,
      });
      expect(omitted.product).not.toHaveProperty("categories");
      expect(omitted.dryRunPreview.categoriesOmitted).toBe(true);
    });
  });

  describe("modal and sync action wiring", () => {
    it("Phase1 modal respects defaultChoice, shields categories from Use Hub (all), and renders warning banner", () => {
      const views = read(
        "src/app/embed/admin/master-catalog/ecommerce/Phase1PortalViews.tsx",
      );
      expect(views).toContain("const choice = choices[f.field] ?? f.defaultChoice;");
      expect(views).toContain("resolveCategorySyncProtection");
      expect(views).toContain("hub-woo-category-warning-");
      expect(views).toContain("overrideWebsiteCategories");
      expect(views).toMatch(
        /choice === "keep_hub" && f\.field === "category_attributes"[\s\S]*?next\[f\.field\] = "accept_woo"/,
      );
    });

    it("row sync action defaults omitted category choice to Use Website and passes preserveWebsiteCategories into pushSkuToWoo", () => {
      const ecomActions = read(
        "src/app/embed/admin/master-catalog/ecommerce/actions.ts",
      );
      expect(ecomActions).toContain("resolveCategorySyncProtection");
      expect(ecomActions).toContain(
        "preserveWebsiteCategories: categoryProtection.preserveWebsiteCategories",
      );

      const masterActions = read(
        "src/app/embed/admin/master-catalog/actions.ts",
      );
      expect(masterActions).toContain("preserveWebsiteCategories?: boolean");
      expect(masterActions).toContain(
        "overrideCategories: options?.preserveWebsiteCategories === false",
      );
    });
  });
});

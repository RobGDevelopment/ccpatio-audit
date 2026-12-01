import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  appendPreviousSku,
  diffHubWooVariations,
  formatVariationDiffSummary,
  katanaSearchNeedles,
  mergePreviousSkusIntoAttributes,
  proposeFinSkuFromBuildDims,
  shouldOfferDimRemint,
} from "@/server/ecommerce/fin-sku-dim-remint-pure";
import {
  computeWooHubRowDiffs,
  type HubRowSnapshot,
  type WooProductSnapshot,
} from "@/server/ecommerce/woo-row-discrepancy";
import { rankKatanaCandidates } from "@/server/ecommerce/katana-match-ranking";

const ROOT = process.cwd();

function read(rel: string) {
  return readFileSync(join(ROOT, rel), "utf8");
}

describe("auto-dimension-sku-remint-and-variation-sync", () => {
  describe("dimension-driven SKU remint suggestion", () => {
    it("remints FIN-OCN-TAB-34X12 → FIN-OCN-TAB-30X12 when width drops to 30", () => {
      const suggestion = proposeFinSkuFromBuildDims({
        currentSku: "FIN-OCN-TAB-34X12",
        dims: { widthIn: 30, depthIn: 12 },
      });
      expect(suggestion.changed).toBe(true);
      expect(suggestion.suggestedSku).toBe("FIN-OCN-TAB-30X12");
      expect(suggestion.sizeToken).toBe("30X12");
      expect(shouldOfferDimRemint("FIN-OCN-TAB-34X12", { widthIn: 30, depthIn: 12 })).toBe(
        true,
      );
    });

    it("preserves -LS / -BAR suffixes on remint", () => {
      const suggestion = proposeFinSkuFromBuildDims({
        currentSku: "FIN-BRV-ARM-SOF-72X34-LS",
        dims: { overallWidthIn: 84, overallDepthIn: 34 },
      });
      expect(suggestion.suggestedSku).toBe("FIN-BRV-ARM-SOF-84X34-LS");
      expect(suggestion.facingSuffix).toBe("-LS");
    });

    it("does not offer remint when dims still match the SKU token", () => {
      const suggestion = proposeFinSkuFromBuildDims({
        currentSku: "FIN-OCN-TAB-30X12",
        dims: { widthIn: 30, depthIn: 12 },
      });
      expect(suggestion.changed).toBe(false);
      expect(suggestion.suggestedSku).toBe("FIN-OCN-TAB-30X12");
    });
  });

  describe("previous_skus / alias helpers", () => {
    it("appendPreviousSku dedupes and uppercases", () => {
      expect(appendPreviousSku(["fin-ocn-tab-34x12"], "FIN-OCN-TAB-34X12")).toEqual([
        "FIN-OCN-TAB-34X12",
      ]);
      expect(appendPreviousSku([], "FIN-OCN-TAB-34X12")).toEqual(["FIN-OCN-TAB-34X12"]);
    });

    it("mergePreviousSkusIntoAttributes writes previous_skus without wiping other attrs", () => {
      const next = mergePreviousSkusIntoAttributes(
        { surface_profile: "powder", previous_skus: ["FIN-OLD"] },
        "FIN-OCN-TAB-34X12",
      );
      expect(next.surface_profile).toBe("powder");
      expect(next.previous_skus).toEqual(["FIN-OLD", "FIN-OCN-TAB-34X12"]);
    });

    it("katanaSearchNeedles includes current, suggested, and prior aliases", () => {
      expect(
        katanaSearchNeedles({
          currentSku: "FIN-OCN-TAB-30X12",
          suggestedSku: "FIN-OCN-TAB-30X12",
          previousSkus: ["FIN-OCN-TAB-34X12"],
          aliases: ["FIN-OCN-TAB-34X12"],
        }),
      ).toEqual(["FIN-OCN-TAB-30X12", "FIN-OCN-TAB-34X12"]);
    });
  });

  describe("variation-aware Hub vs Woo diff", () => {
    it("flags hub_only / woo_only / changed size rows", () => {
      const rows = diffHubWooVariations(
        [
          { sku: "FIN-OCN-TAB-30X12", sizeLabel: '30" × 12"' },
          { sku: "FIN-OCN-TAB-72X12", sizeLabel: '72" × 12"' },
          { sku: "FIN-OCN-TAB-96X12", sizeLabel: '96" × 12"' },
        ],
        [
          { sku: "FIN-OCN-TAB-30X12", sizeLabel: '30" x 12"' },
          { sku: "FIN-OCN-TAB-72X12", sizeLabel: '84" × 12"' },
          { sku: "FIN-OCN-TAB-84X12", sizeLabel: '84" × 12"' },
        ],
      );
      expect(rows.find((r) => r.hubSku === "FIN-OCN-TAB-30X12")?.status).toBe("match");
      expect(rows.find((r) => r.hubSku === "FIN-OCN-TAB-72X12")?.status).toBe("changed");
      expect(rows.find((r) => r.hubSku === "FIN-OCN-TAB-96X12")?.status).toBe("hub_only");
      expect(rows.find((r) => r.wooSku === "FIN-OCN-TAB-84X12")?.status).toBe("woo_only");
      const summary = formatVariationDiffSummary(rows);
      expect(summary.diffCount).toBeGreaterThanOrEqual(3);
      expect(summary.hubText).toContain("FIN-OCN-TAB-30X12");
      expect(summary.wooText).toContain("FIN-OCN-TAB-84X12");
    });

  });
});

describe("auto-dimension-sku-remint-and-variation-sync · woo discrepancy wiring", () => {
  it("includes Size Variations in Hub vs Woo field diffs", () => {
    const hub: HubRowSnapshot = {
      id: "l1",
      globalSku: "FIN-OCN-TAB-30X12",
      wooSku: "FIN-OCN-TAB-30X12",
      productName: "Ocean Coffee Table",
      storefrontDisplayTitle: "Ocean Coffee Table",
      marketingDescription: "Hub long",
      seoDescription: "Hub short",
      slug: "ocean-coffee",
      aluminumMsrp: 1200,
      imageUrl: null,
      model3dGlbUrl: null,
      model3dUsdzUrl: null,
      overallWidthIn: 30,
      overallDepthIn: 12,
    };
    const woo: WooProductSnapshot = {
      wooProductId: 9,
      sku: "FIN-OCN-TAB-30X12-PARENT",
      name: "Ocean Coffee Table",
      slug: "ocean-coffee",
      regularPrice: 1200,
      description: "Woo long",
      shortDescription: "Woo short",
      imageUrl: null,
      glbUrl: null,
      usdzUrl: null,
      productType: "variable",
      variations: [
        { id: 1, sku: "FIN-OCN-TAB-30X12", sizeLabel: '30" × 12"', regularPrice: 1200 },
        { id: 2, sku: "FIN-OCN-TAB-84X12", sizeLabel: '84" × 12"', regularPrice: 1400 },
      ],
    };
    const diff = computeWooHubRowDiffs({
      hub,
      woo,
      hubVariations: [
        { sku: "FIN-OCN-TAB-30X12", sizeLabel: '30" × 12"' },
        { sku: "FIN-OCN-TAB-72X12", sizeLabel: '72" × 12"' },
      ],
    });
    const variationsField = diff.fields.find((f) => f.field === "variations");
    expect(variationsField).toBeTruthy();
    expect(variationsField?.label).toBe("Size Variations");
    expect(variationsField?.defaultChoice).toBe("keep_hub");
    expect(variationsField?.differs).toBe(true);
    expect(diff.variationDiffCount).toBeGreaterThan(0);
    expect(diff.variations.some((v) => v.status === "woo_only")).toBe(true);
    expect(diff.variations.some((v) => v.status === "hub_only")).toBe(true);
  });

  it("defaults Keep Hub on aluminum_msrp even when variations differ", () => {
    const hub: HubRowSnapshot = {
      id: "l2",
      globalSku: "FIN-BRV-ARM-SOF-72X34",
      wooSku: "FIN-BRV-ARM-SOF-72X34",
      productName: "Bravada Armless Sofa",
      storefrontDisplayTitle: "Bravada Armless Sofa",
      marketingDescription: null,
      seoDescription: null,
      slug: null,
      aluminumMsrp: 3875,
      imageUrl: null,
      model3dGlbUrl: null,
      model3dUsdzUrl: null,
    };
    const woo: WooProductSnapshot = {
      wooProductId: 11,
      sku: "FIN-BRV-ARM-SOF-72X34",
      name: "Bravada Armless Sofa",
      slug: null,
      regularPrice: 3500,
      description: null,
      shortDescription: null,
      imageUrl: null,
      glbUrl: null,
      usdzUrl: null,
      variations: [],
    };
    const diff = computeWooHubRowDiffs({ hub, woo });
    const price = diff.fields.find((f) => f.field === "aluminum_msrp");
    expect(price?.defaultChoice).toBe("keep_hub");
    expect(price?.ssotProtected).toBe(true);
    expect(price?.hubValue).toBe(3875);
  });
});

describe("auto-dimension-sku-remint-and-variation-sync · Katana alias ranking", () => {
  it("ranks prior alias SKUs highly when size reminted", () => {
    const ranked = rankKatanaCandidates(
      [
        {
          variantId: 1,
          katanaSku: "FIN-OCN-TAB-34X12",
          katanaName: "Ocean Table 34x12",
          category: "Tables",
          inStock: 1,
          available: 1,
          itemType: "product",
        },
        {
          variantId: 2,
          katanaSku: "OTHER-SKU",
          katanaName: "Other",
          category: "Misc",
          inStock: 0,
          available: 0,
          itemType: "product",
        },
      ],
      {
        targetSku: "FIN-OCN-TAB-30X12",
        aliasSkus: ["FIN-OCN-TAB-34X12"],
        kind: "product",
        limit: 5,
      },
    );
    expect(ranked[0]?.katanaSku).toBe("FIN-OCN-TAB-34X12");
  });
});

describe("auto-dimension-sku-remint-and-variation-sync · wiring + audit undo", () => {
  it("portal remint action + audit restore + UI banners are wired", () => {
    expect(existsSync(join(ROOT, "src/server/ecommerce/fin-sku-dim-remint-pure.ts"))).toBe(
      true,
    );
    expect(existsSync(join(ROOT, "src/server/ecommerce/remint-fin-sku-from-dims.ts"))).toBe(
      true,
    );

    const audit = read("src/server/ecommerce/portal-audit-log.ts");
    expect(audit).toContain("product_sku_reminted");
    expect(audit).toContain("restoreSkuRemint");

    const remint = read("src/server/ecommerce/remint-fin-sku-from-dims.ts");
    expect(remint).toContain("dim_remint");
    expect(remint).toContain("previous_skus");
    expect(remint).toContain("pricing_preserved");
    expect(remint).toContain("restoreSkuRemint");

    const actions = read("src/app/embed/admin/master-catalog/actions.ts");
    expect(actions).toContain("remintFinSkuFromDimsAction");

    const drawer = read(
      "src/app/embed/admin/master-catalog/ecommerce/PortalProductDrawer.tsx",
    );
    expect(drawer).toContain("portal-drawer-suggested-sku-banner");
    expect(drawer).toContain("1-Click Apply New SKU");
    expect(drawer).toContain("Suggested SKU");
    expect(drawer).toContain("aliasSkus={previousSkusForKatana}");

    const views = read(
      "src/app/embed/admin/master-catalog/ecommerce/Phase1PortalViews.tsx",
    );
    expect(views).toContain("hub-woo-variations-");
    expect(views).toContain("Size Variations");
    expect(views).toContain("max-w-6xl");
    expect(views).toContain("w-[95vw]");

    const ecomActions = read(
      "src/app/embed/admin/master-catalog/ecommerce/actions.ts",
    );
    expect(ecomActions).toContain("loadHubFamilyVariationSides");
    expect(ecomActions).toContain("resolveAndSyncHubWooRowAction");
    expect(ecomActions).toContain("pushSkuToWoo");

    const katanaRoute = read("src/app/api/ecommerce/katana-candidates/route.ts");
    expect(katanaRoute).toContain("aliasSkus");
  });
});

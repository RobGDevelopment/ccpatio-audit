import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  applyWooSizeFamilyMembership,
  flagDuplicateStandaloneWooPages,
  formatSizeVariableFacingLabel,
  parseWooSizeFamilyMembership,
  resolveSizeFamilyKey,
  resolveWooProductShape,
  wooProductShapeLabel,
} from "@/server/ecommerce/woo-size-family-membership-pure";
import {
  buildWebsiteFamilyCards,
  websiteFamilyKeyFor,
} from "@/server/ecommerce/website-families";
import { formatVariationsFacing } from "@/server/ecommerce/portal-readiness";
import { computeWooHubRowDiffs } from "@/server/ecommerce/woo-row-discrepancy";
import { wooParentContainerSku } from "@/server/woocommerce/woo-catalog-sync";

const ROOT = process.cwd();
function read(rel: string) {
  return readFileSync(join(ROOT, rel), "utf8");
}

function coffeeRow(
  sku: string,
  name: string,
  attrs?: Record<string, unknown> | null,
) {
  return {
    globalSku: sku,
    wooSku: sku,
    productName: name,
    storefrontDisplayTitle: name,
    overallWidthIn: 36,
    overallDepthIn: 36,
    overallHeightIn: 17,
    aluminumMsrpValue: 1200,
    miaApproved: true,
    attributes: attrs ?? null,
  };
}

describe("woo-size-variation-grouping-and-parent-sync", () => {
  describe("membership pure helpers", () => {
    it("parses and applies woo_size_* attributes without dropping unrelated keys", () => {
      const next = applyWooSizeFamilyMembership(
        { size_label: '36" × 36"', keep_me: true },
        {
          wooSizeVariationOf: true,
          wooSizeParentKey: "Bravada Coffee Table",
          wooSizeAnchorSku: "FIN-BRV-COF-TAB-36X36",
        },
      );
      expect(next.keep_me).toBe(true);
      expect(next.size_label).toBe('36" × 36"');
      expect(parseWooSizeFamilyMembership(next)).toEqual({
        wooSizeVariationOf: true,
        wooSizeParentKey: "bravada coffee table",
        wooSizeAnchorSku: "FIN-BRV-COF-TAB-36X36",
      });

      const cleared = applyWooSizeFamilyMembership(next, {
        wooSizeVariationOf: false,
      });
      expect(cleared.woo_size_variation_of).toBeUndefined();
      expect(cleared.woo_size_parent_key).toBeUndefined();
      expect(cleared.keep_me).toBe(true);
    });

    it("resolveSizeFamilyKey prefers explicit parent key over heuristic", () => {
      const heuristic = websiteFamilyKeyFor({
        globalSku: "FIN-BRV-COF-TAB-28X42",
        productName: 'Odd Title Coffee 28x42',
        storefrontDisplayTitle: null,
      });
      const resolved = resolveSizeFamilyKey({
        attributes: {
          woo_size_variation_of: true,
          woo_size_parent_key: "bravada coffee table",
        },
        heuristicFamilyKey: heuristic,
      });
      expect(resolved).toBe("bravada coffee table");
      expect(resolved).not.toBe(heuristic);
    });

    it("shape labels and duplicate-simple flags are operator-facing", () => {
      expect(wooProductShapeLabel("standalone_simple")).toBe("Standalone Simple");
      expect(wooProductShapeLabel("size_variation")).toBe("Size Variation");
      expect(wooProductShapeLabel("variable_parent_group")).toBe(
        "Variable Parent Group",
      );

      expect(
        resolveWooProductShape({
          membership: {
            wooSizeVariationOf: true,
            wooSizeParentKey: "bravada coffee table",
            wooSizeAnchorSku: null,
          },
        }),
      ).toBe("size_variation");

      expect(
        resolveWooProductShape({
          hubVariationCount: 4,
          wooProductType: "simple",
        }),
      ).toBe("variable_parent_group");

      const flags = flagDuplicateStandaloneWooPages({
        hubChildSkus: [
          "FIN-BRV-COF-TAB-28X42",
          "FIN-BRV-COF-TAB-36X36",
        ],
        wooProducts: [
          {
            id: 101,
            sku: "FIN-BRV-COF-TAB-28X42",
            type: "simple",
            parent_id: 0,
            status: "publish",
          },
        ],
        matchedWoo: {
          sku: "FIN-BRV-COF-TAB-36X36",
          wooProductId: 202,
          productType: "simple",
        },
        hubExpectsVariable: true,
      });
      expect(flags.length).toBeGreaterThanOrEqual(2);
      expect(flags.every((f) => f.message.includes("archive/redirect"))).toBe(
        true,
      );
    });
  });

  describe("Website Family grouping override", () => {
    it("groups mismatched coffee-table titles under explicit woo_size_parent_key", () => {
      const cards = buildWebsiteFamilyCards([
        coffeeRow(
          "FIN-BRV-COF-TAB-28X42",
          'Stray Coffee Piece 28" x 42"',
          {
            woo_size_variation_of: true,
            woo_size_parent_key: "bravada coffee table",
          },
        ),
        coffeeRow(
          "FIN-BRV-COF-TAB-36X36",
          'Bravada Coffee Table 36" X 36"',
          {
            woo_size_variation_of: true,
            woo_size_parent_key: "bravada coffee table",
            woo_size_anchor_sku: "FIN-BRV-COF-TAB-36X36",
          },
        ),
        coffeeRow(
          "FIN-BRV-COF-TAB-42X56",
          'Another Odd Table 42x56',
          {
            woo_size_parent_key: "bravada coffee table",
          },
        ),
      ]);
      expect(cards).toHaveLength(1);
      expect(cards[0]!.familyKey).toBe("bravada coffee table");
      expect(cards[0]!.productKind).toBe("variable_parent");
      expect(cards[0]!.children).toHaveLength(3);
      expect(cards[0]!.children.map((c) => c.globalSku)).toEqual(
        expect.arrayContaining([
          "FIN-BRV-COF-TAB-28X42",
          "FIN-BRV-COF-TAB-36X36",
          "FIN-BRV-COF-TAB-42X56",
        ]),
      );
    });

    it("leaves unset sofa/chaise families on title heuristics", () => {
      const cards = buildWebsiteFamilyCards([
        {
          globalSku: "FIN-BRV-ARM-SOF-72X34",
          productName: 'Bravada Sofa 72" x 34"',
          storefrontDisplayTitle: 'Bravada Sofa 72" x 34"',
          overallWidthIn: 72,
          overallDepthIn: 34,
          overallHeightIn: 31,
          aluminumMsrpValue: 3875,
          miaApproved: true,
        },
        {
          globalSku: "FIN-BRV-ARM-SOF-96X34",
          productName: 'Bravada Sofa 96" x 34"',
          storefrontDisplayTitle: 'Bravada Sofa 96" x 34"',
          overallWidthIn: 96,
          overallDepthIn: 34,
          overallHeightIn: 31,
          aluminumMsrpValue: 4200,
          miaApproved: true,
        },
      ]);
      expect(cards).toHaveLength(1);
      expect(cards[0]!.productKind).toBe("variable_parent");
      expect(cards[0]!.familyTitle.toLowerCase()).toContain("sofa");
    });
  });

  describe("Hub vs Woo shape + parent shell SKU", () => {
    it("flags standalone Woo simple when Hub expects a multi-size family", () => {
      const diff = computeWooHubRowDiffs({
        hub: {
          id: "1",
          globalSku: "FIN-BRV-COF-TAB-36X36",
          wooSku: "FIN-BRV-COF-TAB-36X36",
          productName: 'Bravada Coffee Table 36" X 36"',
          storefrontDisplayTitle: 'Bravada Coffee Table 36" X 36"',
          marketingDescription: null,
          seoDescription: null,
          slug: null,
          aluminumMsrp: 1200,
          imageUrl: null,
          model3dGlbUrl: null,
          model3dUsdzUrl: null,
          attributes: {
            woo_size_variation_of: true,
            woo_size_parent_key: "bravada coffee table",
          },
        },
        woo: {
          wooProductId: 99,
          sku: "FIN-BRV-COF-TAB-36X36",
          name: "Bravada Coffee Table 36x36",
          slug: "bravada-coffee-36",
          regularPrice: 1200,
          description: null,
          shortDescription: null,
          imageUrl: null,
          glbUrl: null,
          usdzUrl: null,
          productType: "simple",
          variations: [],
        },
        hubVariations: [
          { sku: "FIN-BRV-COF-TAB-28X42", sizeLabel: '28" × 42"' },
          { sku: "FIN-BRV-COF-TAB-36X36", sizeLabel: '36" × 36"' },
        ],
      });
      expect(diff.productShape).toBe("size_variation");
      expect(diff.productShapeLabel).toBe("Size Variation");
      expect(diff.duplicateStandaloneWooPages.length).toBeGreaterThan(0);
      expect(diff.duplicateStandaloneWooPages[0]!.message).toContain(
        "archive/redirect",
      );
      expect(diff.variations.some((v) => v.hubSku === "FIN-BRV-COF-TAB-36X36")).toBe(
        true,
      );
    });

    it("keeps variable parent shell as ANCHOR-PARENT and children as FIN-*", () => {
      expect(wooParentContainerSku("FIN-BRV-COF-TAB-36X36", true)).toBe(
        "FIN-BRV-COF-TAB-36X36-PARENT",
      );
      expect(wooParentContainerSku("FIN-BRV-COF-TAB-36X36", false)).toBe(
        "FIN-BRV-COF-TAB-36X36",
      );
      const actions = read("src/app/embed/admin/master-catalog/actions.ts");
      expect(actions).toContain("woo_size_anchor_sku");
      expect(actions).toContain("wooParentContainerSku(anchor.globalSku, isVariable)");
    });
  });

  describe("readiness label + drawer/UI contracts", () => {
    it("shows Variable · N sizes for multi-size freestanding families", () => {
      expect(
        formatSizeVariableFacingLabel({
          sizeVariationCount: 4,
          familyProductKind: "variable_parent",
        }),
      ).toBe("Variable · 4 sizes");

      expect(
        formatVariationsFacing({
          globalSku: "FIN-BRV-COF-TAB-36X36",
          productName: "Bravada Coffee Table",
          sizeVariationCount: 4,
          familyProductKind: "variable_parent",
        }),
      ).toBe("Variable · 4 sizes");

      // Single freestanding table remains Simple
      expect(
        formatVariationsFacing({
          globalSku: "FIN-BRV-COF-TAB-36X36",
          productName: "Bravada Coffee Table",
          sizeVariationCount: 1,
        }),
      ).toBe("Simple");
    });

    it("drawer + Hub vs Woo surfaces expose membership controls and badges", () => {
      const drawer = read(
        "src/app/embed/admin/master-catalog/ecommerce/PortalProductDrawer.tsx",
      );
      expect(drawer).toContain('data-testid="portal-drawer-size-variation-of-parent"');
      expect(drawer).toContain('data-testid="portal-drawer-size-parent-key"');
      expect(drawer).toContain("wooSizeVariationOf");

      const views = read(
        "src/app/embed/admin/master-catalog/ecommerce/Phase1PortalViews.tsx",
      );
      expect(views).toContain("hub-woo-product-shape-");
      expect(views).toContain("hub-woo-duplicate-simples-");
      expect(views).toContain("archive/redirect after Variable push");

      const audit = read("src/server/ecommerce/portal-audit-log.ts");
      expect(audit).toContain("woo_size_family_membership_set");
      expect(audit).toContain("woo_size_family_membership_cleared");
    });

    it("phase lock + docs target this phase", () => {
      const lock = JSON.parse(read(".cursor/phase.lock")) as {
        phase_id: string;
      };
      expect(lock.phase_id).toBe("woo-size-variation-grouping-and-parent-sync");
      expect(read("BUILD_PLAN.md")).toContain(
        "woo-size-variation-grouping-and-parent-sync",
      );
      expect(read("PROJECT_STATE.md")).toContain(
        "woo-size-variation-grouping-and-parent-sync",
      );
      expect(read("docs/cad_3d_bom_build_plan.md")).toContain(
        "woo-size-variation-grouping-and-parent-sync",
      );
    });
  });
});

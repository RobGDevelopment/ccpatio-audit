/**
 * Woo ↔ Hub parity hardening: SKU/alias match, status normalization,
 * non-destructive surgical payload (dims/categories), Dekton Entzo/Nilium bridges.
 */
import { describe, expect, it } from "vitest";
import {
  hubVisibilityParityLabel,
  hubWooStatusEquivalent,
  wooStockParityLabel,
} from "@/lib/woo-hub-status-parity";
import {
  resolveEcommerceFinishSku,
  ecommerceFinishBySku,
} from "@/server/ecommerce/ecommerce-32-finish-roster";
import {
  resolveFinishValueToSku,
  canonicalizeFinishSkuForDedupe,
} from "@/server/woocommerce/finish-keys";
import {
  buildNonDestructiveWooDimensions,
  buildSurgicalWooPayload,
  type HubParentInput,
} from "@/server/woocommerce/woo-catalog-sync";
import {
  canAutoFillWooMatch,
  pickBestWooMatch,
  scoreWooCandidate,
} from "@/server/ecommerce/woo-sku-matcher";
import {
  computeWooHubRowDiffs,
  type HubRowSnapshot,
  type WooProductSnapshot,
} from "@/server/ecommerce/woo-row-discrepancy";

const units = { weightUnit: "lb" as const, dimensionUnit: "in" as const };

function hubBase(
  overrides: Partial<HubRowSnapshot> & Pick<HubRowSnapshot, "id" | "globalSku">,
): HubRowSnapshot {
  return {
    wooSku: overrides.globalSku,
    productName: "Item",
    storefrontDisplayTitle: null,
    marketingDescription: null,
    seoDescription: null,
    slug: null,
    aluminumMsrp: null,
    imageUrl: null,
    model3dGlbUrl: null,
    model3dUsdzUrl: null,
    ...overrides,
  };
}

function wooBase(
  overrides: Partial<WooProductSnapshot> &
    Pick<WooProductSnapshot, "wooProductId" | "sku" | "name">,
): WooProductSnapshot {
  return {
    slug: null,
    regularPrice: null,
    description: null,
    shortDescription: null,
    imageUrl: null,
    glbUrl: null,
    usdzUrl: null,
    ...overrides,
  };
}

function minimalParent(
  overrides: Partial<HubParentInput> & { sku: string; name: string },
): HubParentInput {
  return {
    productType: "simple",
    status: "publish",
    variations: [
      {
        sku: overrides.sku,
        regularPrice: "4290",
        salePrice: "",
        weightLb: 80,
        lengthIn: null,
        widthIn: null,
        heightIn: null,
      },
    ],
    ...overrides,
  };
}

describe("woo-hub-parity-hardening", () => {
  describe("status parity (web_visible ↔ instock)", () => {
    it("maps Hub visibility flags to parity labels", () => {
      expect(
        hubVisibilityParityLabel({ isWebVisible: true, syncToWoo: true }),
      ).toBe("web_visible");
      expect(
        hubVisibilityParityLabel({ isWebVisible: false, syncToWoo: true }),
      ).toBe("web_hidden");
      expect(
        hubVisibilityParityLabel({ isWebVisible: true, syncToWoo: false }),
      ).toBe("hub_not_syncing");
    });

    it("normalizes Woo stock_status tokens", () => {
      expect(wooStockParityLabel("instock")).toBe("instock");
      expect(wooStockParityLabel("out of stock")).toBe("outofstock");
      expect(wooStockParityLabel("on-backorder")).toBe("onbackorder");
      expect(wooStockParityLabel(null, false)).toBe("outofstock");
    });

    it("treats web_visible and instock as equivalent", () => {
      expect(hubWooStatusEquivalent("web_visible", "instock")).toBe(true);
      expect(hubWooStatusEquivalent("web_visible", "onbackorder")).toBe(true);
      expect(hubWooStatusEquivalent("web_hidden", "outofstock")).toBe(true);
      expect(hubWooStatusEquivalent("web_visible", "outofstock")).toBe(false);
      expect(hubWooStatusEquivalent("hub_not_syncing", "instock")).toBe(false);
    });

    it("computeWooHubRowDiffs does not false-flag web_visible vs instock", () => {
      const hub = hubBase({
        id: "1",
        globalSku: "FIN-BRV-ARM-SOF-72X34",
        wooSku: "FIN-BRV-ARM-SOF-72X34",
        productName: "Bravada Sofa",
        aluminumMsrp: 4290,
        isWebVisible: true,
        syncToWoo: true,
      });
      const woo = wooBase({
        wooProductId: 1,
        sku: "FIN-BRV-ARM-SOF-72X34",
        name: "Bravada Sofa",
        regularPrice: 4290,
        stockStatus: "instock",
      });
      const diff = computeWooHubRowDiffs({ hub, woo });
      const stock = diff.fields.find((f) => f.field === "stock_status");
      expect(stock?.differs).toBe(false);
      expect(stock?.acceptAllowed).toBe(false);
    });

    it("still flags web_visible vs outofstock", () => {
      const hub = hubBase({
        id: "1",
        globalSku: "FIN-X",
        productName: "X",
        isWebVisible: true,
        syncToWoo: true,
      });
      const woo = wooBase({
        wooProductId: 2,
        sku: "FIN-X",
        name: "X",
        stockStatus: "outofstock",
      });
      const stock = computeWooHubRowDiffs({ hub, woo }).fields.find(
        (f) => f.field === "stock_status",
      );
      expect(stock?.differs).toBe(true);
    });
  });

  describe("Dekton Entzo / Nilium alias parity", () => {
    it.each([
      ["STN-DKT-EDORA", "DKT-EDORA"],
      ["STN-DKT-ENTZO", "DKT-EDORA"],
      ["DKT-ENTZO", "DKT-EDORA"],
      ["edora", "DKT-EDORA"],
      ["Entzo", "DKT-EDORA"],
      ["STN-DKT-NILIUM", "DKT-NILIUM"],
      ["Nilium", "DKT-NILIUM"],
      ["STN-DKT-ALDEM", "DKT-ALDEM"],
      ["STN-DKT-AURA", "DKT-AURA"],
      ["STN-DKT-LUMINA", "DKT-LUMINA"],
      ["STN-DKT-STRATO", "DKT-STRATO"],
    ])("resolves %s → %s via finish-keys", (raw, expected) => {
      expect(resolveFinishValueToSku(raw, "dekton")).toBe(expected);
    });

    it.each([
      "STN-DKT-EDORA",
      "STN-DKT-ENTZO",
      "DKT-ENTZO",
      "STN-DKT-NILIUM",
      "STN-DKT-ALDEM",
      "STN-DKT-AURA",
      "STN-DKT-LUMINA",
      "STN-DKT-STRATO",
    ])("canonicalizeFinishSkuForDedupe(%s) bridges to roster SKU", (raw) => {
      const expected = resolveFinishValueToSku(raw, "dekton");
      expect(canonicalizeFinishSkuForDedupe(raw)).toBe(expected);
    });

    it("roster resolveEcommerceFinishSku mirrors dekton-master-map full STN keys", () => {
      expect(resolveEcommerceFinishSku("STN-DKT-EDORA")).toBe("DKT-EDORA");
      expect(resolveEcommerceFinishSku("STN-DKT-NILIUM")).toBe("DKT-NILIUM");
      expect(ecommerceFinishBySku("DKT-EDORA")?.displayName).toBe("Entzo");
      expect(ecommerceFinishBySku("DKT-NILIUM")?.displayName).toBe("Nilium");
      // Edora is an alias spelling — must NOT mint a separate SKU
      expect(resolveEcommerceFinishSku("DKT-EDORA")).toBe("DKT-EDORA");
      expect(resolveEcommerceFinishSku("Edora")).toBeNull(); // roster is SKU/alias only
    });
  });

  describe("non-destructive surgical Hub→Woo payload", () => {
    it("omits blank dimension axes instead of sending empty strings", () => {
      expect(
        buildNonDestructiveWooDimensions({
          lengthIn: 72,
          widthIn: null,
          heightIn: undefined,
          units,
        }),
      ).toEqual({ length: "72.00" });
      expect(
        buildNonDestructiveWooDimensions({
          lengthIn: null,
          widthIn: null,
          heightIn: null,
          units,
        }),
      ).toBeNull();
    });

    it("buildSurgicalWooPayload omits dimensions and categories when Hub dims empty", () => {
      const built = buildSurgicalWooPayload(
        minimalParent({
          sku: "FIN-BRV-ARM-SOF-72X34",
          name: "Bravada Sofa",
        }),
        units,
      );
      expect(built.product).not.toHaveProperty("categories");
      expect(built.product).not.toHaveProperty("dimensions");
      // Partial dims: only populated axes
      const withLen = buildSurgicalWooPayload(
        minimalParent({
          sku: "FIN-BRV-ARM-SOF-72X34",
          name: "Bravada Sofa",
          variations: [
            {
              sku: "FIN-BRV-ARM-SOF-72X34",
              regularPrice: "4290",
              salePrice: "",
              weightLb: 80,
              lengthIn: 72,
              widthIn: null,
              heightIn: null,
            },
          ],
        }),
        units,
      );
      expect(withLen.product.dimensions).toEqual({ length: "72.00" });
      expect(withLen.product.dimensions).not.toHaveProperty("width");
      expect(withLen.product.dimensions).not.toHaveProperty("height");
    });

    it("variable variations omit dimensions when Hub has no dims", () => {
      const built = buildSurgicalWooPayload(
        {
          sku: "FIN-BRV-ARM-SOF-PARENT",
          name: "Bravada Sofa Family",
          productType: "variable",
          status: "publish",
          variations: [
            {
              sku: "FIN-BRV-ARM-SOF-72X34",
              regularPrice: "4290",
              salePrice: "",
              weightLb: 80,
              sizeLabel: '72" × 34"',
              lengthIn: null,
              widthIn: null,
              heightIn: null,
            },
          ],
        },
        units,
      );
      const created = built.variationBatch.create[0];
      expect(created).toBeDefined();
      expect(created).not.toHaveProperty("dimensions");
    });
  });

  describe("SKU matcher auto-fill guardrails", () => {
    it("blocks generic sofa/ottoman name collisions without collection+dims", () => {
      const scored = scoreWooCandidate(
        { globalSku: "FIN-BRV-ARM-SOF-72X34", productName: "Sofa" },
        { sku: "FIN-OTHER-SOF-60X30", name: "Sofa" },
      );
      expect(scored.tier).toBe(0);
      expect(scored.reason).toBe("generic_name_blocked");
      expect(canAutoFillWooMatch(scored)).toBe(false);
    });

    it("exact FIN SKU still auto-fills at tier 1", () => {
      const best = pickBestWooMatch(
        { globalSku: "FIN-BRV-ARM-SOF-72X34" },
        [{ sku: "FIN-BRV-ARM-SOF-72X34", name: "Anything" }],
      );
      expect(best.tier).toBe(1);
      expect(canAutoFillWooMatch(best)).toBe(true);
    });

    it("substring name without dims cannot auto-fill", () => {
      const scored = scoreWooCandidate(
        {
          globalSku: "FIN-BRV-ARM-SOF-72X34",
          productName: "Bravada Arm Sofa 72x34 Deep Seat",
          collectionLabel: "Bravada",
        },
        {
          sku: "FIN-MISMATCH-99",
          name: "Bravada Arm Sofa",
          collection: "Bravada",
        },
      );
      expect(canAutoFillWooMatch(scored)).toBe(false);
      expect(scored.confidence).toBeLessThan(0.92);
    });
  });

  describe("category_attributes defaults to Use Website (Woo WP-managed)", () => {
    it("defaults category_attributes to accept_woo (Use Website) so Woo categories stay intact", () => {
      const hub = hubBase({
        id: "1",
        globalSku: "FIN-X",
        productName: "X",
        categoryAttributesSummary: null,
      });
      const woo = wooBase({
        wooProductId: 1,
        sku: "FIN-X",
        name: "X",
        categoriesSummary: "Seating, Outdoor",
        attributesSummary: "Size: 72x34",
      });
      const cats = computeWooHubRowDiffs({ hub, woo }).fields.find(
        (f) => f.field === "category_attributes",
      );
      expect(cats?.differs).toBe(true);
      expect(cats?.acceptAllowed).toBe(true);
      expect(cats?.defaultChoice).toBe("accept_woo");
    });
  });
});

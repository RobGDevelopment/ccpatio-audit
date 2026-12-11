/**
 * Hardening pass: Mapper C copy alignment, pull-feed family description,
 * harvest parseProducts field completeness, non-destructive _w3d_enabled / sale_price,
 * Ultraleather + Dekton SSOT/swatch alignment.
 */
import { describe, expect, it } from "vitest";
import { mapFinishedGoodToWooCommerce, normalizeCopy } from "@/mappers/woocommerce";
import { resolveFamilyDescription } from "@/server/ecommerce/woo-pull-feed";
import {
  parseProducts,
  parseWooImageSrcs,
  parseWooPriceField,
} from "@/server/ecommerce/woo-store-provisioner";
import {
  ACF_ADDON_PRICE_KEYS,
  buildNonDestructiveSalePrice,
  buildSurgicalWooPayload,
  resolveW3dEnabledMetaValue,
  type HubParentInput,
} from "@/server/woocommerce/woo-catalog-sync";
import {
  ecommerceFinishBySku,
  resolveEcommerceFinishSku,
  ECOMMERCE_32_FINISHES,
} from "@/server/ecommerce/ecommerce-32-finish-roster";
import {
  resolveFinishValueToSku,
  CANONICAL_DEKTON_DISPLAY_NAMES,
} from "@/server/woocommerce/finish-keys";
import { buildActiveDektonSwatchesJson } from "@/server/ecommerce/storefront-swatches";

const units = { weightUnit: "lb" as const, dimensionUnit: "in" as const };

function simpleParent(
  overrides: Partial<HubParentInput> & { sku: string; name: string },
): HubParentInput {
  return {
    productType: "simple",
    status: "publish",
    variations: [
      {
        sku: overrides.sku,
        regularPrice: "4290",
        salePrice: overrides.variations?.[0]?.salePrice ?? null,
        weightLb: 80,
        lengthIn: 72,
        widthIn: 34,
        heightIn: 30,
      },
    ],
    ...overrides,
  };
}

describe("Mapper C — description / short_description alignment", () => {
  it("maps description→marketing and short_description→seoDescription", () => {
    const result = mapFinishedGoodToWooCommerce({
      globalSku: "FIN-TEST-SOF-72X34",
      name: "Test Sofa",
      msrp: "1000",
      description: "Marketing long",
      seoDescription: "SEO short",
      seoTitle: "SEO Title | Brand",
      syncToWoo: true,
      syncToClover: false,
    });
    expect(result.skip).toBe(false);
    if (result.skip) return;
    expect(result.payload.description).toBe("Marketing long");
    expect(result.payload.short_description).toBe("SEO short");
  });

  it("normalizeCopy collapses whitespace and blanks empty/HTML-whitespace", () => {
    expect(normalizeCopy(null)).toBe("");
    expect(normalizeCopy(undefined)).toBe("");
    expect(normalizeCopy("   ")).toBe("");
    expect(normalizeCopy("  a   b\n\nc  ")).toBe("a b c");
  });
});

describe("Pull-feed family description precedence", () => {
  it("prefers seed marketing over child and product fallbacks", () => {
    expect(
      resolveFamilyDescription({
        seedMarketingDescription: "Seed marketing",
        childMarketingDescriptions: ["Child A", "Child B"],
        seedProductDescription: "Catalog fallback",
      }),
    ).toBe("Seed marketing");
  });

  it("falls back to first non-empty child marketing when seed empty", () => {
    expect(
      resolveFamilyDescription({
        seedMarketingDescription: "  ",
        childMarketingDescriptions: ["", null, "  Child wins  "],
        seedProductDescription: "Catalog",
      }),
    ).toBe("Child wins");
  });

  it("falls back to product description last; returns null when all empty", () => {
    expect(
      resolveFamilyDescription({
        seedMarketingDescription: null,
        childMarketingDescriptions: [null, ""],
        seedProductDescription: "Finished goods copy",
      }),
    ).toBe("Finished goods copy");
    expect(
      resolveFamilyDescription({
        seedMarketingDescription: "",
        childMarketingDescriptions: [],
        seedProductDescription: "   ",
      }),
    ).toBeNull();
  });
});

describe("Harvest parseProducts field completeness", () => {
  it("extracts description, images, and price fields from realistic Woo payloads", () => {
    const [hit] = parseProducts([
      {
        id: 42,
        sku: "fin-brv-arm-sof-72x34",
        name: "Bravada Sofa",
        status: "publish",
        type: "simple",
        description: "<p>Long HTML body</p>",
        short_description: "Short blurb",
        price: "4290.00",
        regular_price: "4290.00",
        sale_price: "3990",
        images: [
          { src: "https://cdn.example/hero.jpg", id: 1 },
          { src: "https://cdn.example/gal.jpg", id: 2 },
          { src: "not-a-url", id: 3 },
          null,
          { id: 4 },
        ],
        meta_data: [{ key: "_w3d_enabled", value: "1" }],
      },
    ]);
    expect(hit).toBeDefined();
    expect(hit?.sku).toBe("FIN-BRV-ARM-SOF-72X34");
    expect(hit?.description).toBe("<p>Long HTML body</p>");
    expect(hit?.short_description).toBe("Short blurb");
    expect(hit?.price).toBe("4290.00");
    expect(hit?.regular_price).toBe("4290.00");
    expect(hit?.sale_price).toBe("3990");
    expect(hit?.images).toEqual([
      { src: "https://cdn.example/hero.jpg" },
      { src: "https://cdn.example/gal.jpg" },
    ]);
    expect(hit?.primary_image_url).toBe("https://cdn.example/hero.jpg");
  });

  it("survives malformed / missing description, images, and price without crashing", () => {
    const rows = parseProducts([
      { id: 1, sku: "FIN-A", description: null, images: "bad", price: { n: 1 }, sale_price: [] },
      { id: 2, sku: "FIN-B", description: "   ", short_description: "", images: [], price: "" },
      { id: "nope" },
      null,
      7,
    ]);
    expect(rows).toHaveLength(2);
    expect(rows[0]?.description).toBeUndefined();
    expect(rows[0]?.images).toBeUndefined();
    expect(rows[0]?.price).toBeUndefined();
    expect(rows[1]?.description).toBeUndefined();
    expect(rows[1]?.price).toBeUndefined();
  });

  it("parseWooPriceField / parseWooImageSrcs helpers are null-safe", () => {
    expect(parseWooPriceField(12.5)).toBe("12.5");
    expect(parseWooPriceField("  9.99 ")).toBe("9.99");
    expect(parseWooPriceField("")).toBeNull();
    expect(parseWooPriceField({})).toBeNull();
    expect(parseWooPriceField(Number.NaN)).toBeNull();
    expect(parseWooImageSrcs([{ src: "https://a" }, { src: "ftp://b" }])).toEqual([
      { src: "https://a" },
    ]);
  });
});

describe("Non-destructive _w3d_enabled & sale_price", () => {
  it("buildNonDestructiveSalePrice omits blank/null and formats valid money", () => {
    expect(buildNonDestructiveSalePrice(null)).toBeNull();
    expect(buildNonDestructiveSalePrice("")).toBeNull();
    expect(buildNonDestructiveSalePrice("  ")).toBeNull();
    expect(buildNonDestructiveSalePrice("abc")).toBeNull();
    expect(buildNonDestructiveSalePrice("900")).toBe("900.00");
    expect(buildNonDestructiveSalePrice(0)).toBe("0.00");
  });

  it("resolveW3dEnabledMetaValue normalizes booleans and preserves existing Woo as yes/no", () => {
    expect(resolveW3dEnabledMetaValue({ hubValue: true })).toBe("yes");
    expect(resolveW3dEnabledMetaValue({ hubValue: false })).toBe("no");
    expect(resolveW3dEnabledMetaValue({ hubValue: "yes" })).toBe("yes");
    expect(resolveW3dEnabledMetaValue({ hubValue: "1" })).toBe("yes");
    expect(resolveW3dEnabledMetaValue({ hubValue: "" })).toBeNull();
    expect(
      resolveW3dEnabledMetaValue({
        hubValue: null,
        existingMeta: [{ key: "_w3d_enabled", value: "1" }],
      }),
    ).toBe("yes");
    expect(
      resolveW3dEnabledMetaValue({
        hubValue: undefined,
        existingMeta: [{ key: "_w3d_enabled", value: "" }],
      }),
    ).toBeNull();
  });

  it("buildSurgicalWooPayload omits blank sale_price and blank _w3d_enabled", () => {
    const blank = buildSurgicalWooPayload(
      simpleParent({
        sku: "FIN-BRV-ARM-SOF-72X34",
        name: "Bravada Sofa",
        variations: [
          {
            sku: "FIN-BRV-ARM-SOF-72X34",
            regularPrice: "4290",
            salePrice: "",
            weightLb: 80,
            lengthIn: 72,
            widthIn: 34,
            heightIn: 30,
          },
        ],
      }),
      units,
    );
    expect(blank.product).not.toHaveProperty("sale_price");
    const meta = blank.product.meta_data as Array<{ key: string; value: string }>;
    expect(meta.some((m) => m.key === "_w3d_enabled")).toBe(false);

    const withSale = buildSurgicalWooPayload(
      simpleParent({
        sku: "FIN-BRV-ARM-SOF-72X34",
        name: "Bravada Sofa",
        w3dEnabled: true,
        variations: [
          {
            sku: "FIN-BRV-ARM-SOF-72X34",
            regularPrice: "4290",
            salePrice: "3900",
            weightLb: 80,
            lengthIn: 72,
            widthIn: 34,
            heightIn: 30,
          },
        ],
      }),
      units,
    );
    expect(withSale.product.sale_price).toBe("3900.00");
    const meta2 = withSale.product.meta_data as Array<{ key: string; value: string }>;
    expect(meta2.find((m) => m.key === "_w3d_enabled")?.value).toBe("yes");
  });

  it("preserves existing Woo _w3d_enabled when Hub omits; variable sale_price omitted when blank", () => {
    const built = buildSurgicalWooPayload(
      {
        sku: "FIN-BRV-ARM-SOF-PARENT",
        name: "Bravada Family",
        productType: "variable",
        status: "publish",
        existingMeta: [{ key: "_w3d_enabled", value: "1" }],
        variations: [
          {
            sku: "FIN-BRV-ARM-SOF-72X34",
            regularPrice: "4290",
            salePrice: null,
            weightLb: 80,
            sizeLabel: '72" × 34"',
            lengthIn: 72,
            widthIn: 34,
            heightIn: 30,
          },
        ],
      },
      units,
    );
    const meta = built.product.meta_data as Array<{ key: string; value: string }>;
    expect(meta.find((m) => m.key === "_w3d_enabled")?.value).toBe("yes");
    expect(built.variationBatch.create[0]).not.toHaveProperty("sale_price");
  });
});

describe("Ultraleather & Dekton SSOT / swatch / pricing alignment", () => {
  it("DKT-EDORA displays Entzo; Edora/Entzo aliases resolve to DKT-EDORA only", () => {
    expect(ecommerceFinishBySku("DKT-EDORA")?.displayName).toBe("Entzo");
    expect(ecommerceFinishBySku("DKT-NILIUM")?.displayName).toBe("Nilium");
    expect(resolveEcommerceFinishSku("STN-DKT-EDORA")).toBe("DKT-EDORA");
    expect(resolveEcommerceFinishSku("STN-DKT-ENTZO")).toBe("DKT-EDORA");
    expect(resolveEcommerceFinishSku("STN-DKT-NILIUM")).toBe("DKT-NILIUM");
    expect(resolveFinishValueToSku("Entzo")).toBe("DKT-EDORA");
    expect(resolveFinishValueToSku("Edora")).toBe("DKT-EDORA");
    expect(resolveFinishValueToSku("Nilium")).toBe("DKT-NILIUM");
    // Entzo is alias — never a separate roster SKU
    expect(ECOMMERCE_32_FINISHES.some((f) => f.sku === "DKT-ENTZO")).toBe(false);
    expect(CANONICAL_DEKTON_DISPLAY_NAMES["DKT-EDORA"]).toBe("Entzo");
  });

  it("dekton swatch JSON emits Edora/Nilium keys without blanking addon price keys", () => {
    const json = buildActiveDektonSwatchesJson();
    expect(json).toContain("DKT-EDORA");
    expect(json).toContain("DKT-NILIUM");
    expect(json).toContain("Entzo");
    expect(json).toContain("Nilium");
    // Surgical push only emits ACF addon prices when Hub has values — empty addonPrices omit keys
    const built = buildSurgicalWooPayload(
      simpleParent({
        sku: "FIN-BRV-ARM-SOF-72X34",
        name: "Bravada Sofa",
        dektonSwatchesJson: json,
        addonPrices: { dekton_sidearm_price: "250" },
      }),
      units,
    );
    const meta = built.product.meta_data as Array<{ key: string; value: string }>;
    expect(meta.find((m) => m.key === "acf_dekton_swatches_json")?.value).toContain("DKT-EDORA");
    expect(meta.find((m) => m.key === "dekton_sidearm_price")?.value).toBe("250.00");
    for (const key of ACF_ADDON_PRICE_KEYS) {
      if (key === "dekton_sidearm_price") continue;
      expect(meta.some((m) => m.key === key)).toBe(false);
    }
  });

  it("roster includes exactly 4 Ultraleather finishes", () => {
    const ultra = ECOMMERCE_32_FINISHES.filter((f) => f.family === "ultraleather");
    expect(ultra).toHaveLength(4);
  });
});

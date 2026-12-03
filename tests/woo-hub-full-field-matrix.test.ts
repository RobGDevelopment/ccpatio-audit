import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  WOO_HUB_COMPARISON_FIELD_SPECS,
  WOO_HUB_TEXT_BACKFILL_FIELDS,
  computeWooHubRowDiffs,
  formatDimensionsSummary,
  parseDimensionsSummaryForApply,
  parseWooProductRowForDiff,
  planWooHubFieldApplies,
  type HubRowSnapshot,
  type WooHubDiffField,
  type WooProductSnapshot,
} from "@/server/ecommerce/woo-row-discrepancy";

const ROOT = process.cwd();

function read(rel: string) {
  return readFileSync(join(ROOT, rel), "utf8");
}

function hubBase(
  overrides: Partial<HubRowSnapshot> & Pick<HubRowSnapshot, "id" | "globalSku">,
): HubRowSnapshot {
  return {
    wooSku: overrides.globalSku,
    productName: "Item",
    storefrontDisplayTitle: null,
    marketingDescription: null,
    seoDescription: null,
    subheaderText: null,
    slug: null,
    aluminumMsrp: null,
    salePrice: null,
    imageUrl: null,
    model3dGlbUrl: null,
    model3dUsdzUrl: null,
    productVideoUrl: null,
    operatorLockedFields: [],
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
    salePrice: null,
    description: null,
    shortDescription: null,
    subheaderText: null,
    imageUrl: null,
    glbUrl: null,
    usdzUrl: null,
    productVideoUrl: null,
    ...overrides,
  };
}

describe("woo-hub-full-field-matrix", () => {
  describe("comparison field registry completeness", () => {
    it("exports a non-empty field matrix covering core Woo catalog keys", () => {
      const fields = WOO_HUB_COMPARISON_FIELD_SPECS.map((s) => s.field);
      expect(fields).toEqual(
        expect.arrayContaining([
          "aluminum_msrp",
          "sale_price",
          "storefront_display_title",
          "marketing_description",
          "seo_description",
          "subheader_text",
          "image_url",
          "gallery_images",
          "sku",
          "stock_status",
          "category_attributes",
          "dimensions_summary",
          "model_3d_glb_url",
          "model_3d_usdz_url",
          "product_video_url",
          "acf_meta_summary",
          "slug",
          "variations",
        ]),
      );
      expect(new Set(fields).size).toBe(fields.length);
    });

    it("computeWooHubRowDiffs emits every registry field", () => {
      const diff = computeWooHubRowDiffs({
        hub: hubBase({ id: "1", globalSku: "FIN-X", productName: "X" }),
        woo: wooBase({ wooProductId: 1, sku: "FIN-X", name: "X" }),
      });
      const emitted = new Set(diff.fields.map((f) => f.field));
      for (const spec of WOO_HUB_COMPARISON_FIELD_SPECS) {
        expect(emitted.has(spec.field)).toBe(true);
      }
    });

    it("matrix markdown artifact exists and documents description mappings", () => {
      const path = join(ROOT, "tmp/woo-hub-full-field-matrix.md");
      expect(existsSync(path)).toBe(true);
      const md = read("tmp/woo-hub-full-field-matrix.md");
      expect(md).toContain("marketing_description");
      expect(md).toContain("seo_description");
      expect(md).toContain("subheader_text");
      expect(md).toContain("acf_dekton_swatches_json");
      expect(md).toContain("Bidirectional/Choice");
    });
  });

  describe("Use Woo fill-empty backfill for text / description fields", () => {
    it("allows Accept Woo on empty Hub long/short description when Woo has copy", () => {
      const hub = hubBase({
        id: "1",
        globalSku: "FIN-BRV-ARM-SOF-72X34",
        productName: "Bravada Sofa",
        marketingDescription: null,
        seoDescription: "",
        aluminumMsrp: 4290,
      });
      const woo = wooBase({
        wooProductId: 9,
        sku: "FIN-BRV-ARM-SOF-72X34",
        name: "Bravada Sofa",
        regularPrice: 4290,
        description: "<p>Woo <strong>long</strong> copy</p>",
        shortDescription: "Woo short blurb",
      });
      const diff = computeWooHubRowDiffs({ hub, woo });
      const long = diff.fields.find((f) => f.field === "marketing_description");
      const short = diff.fields.find((f) => f.field === "seo_description");
      expect(long?.differs).toBe(true);
      expect(long?.acceptAllowed).toBe(true);
      expect(long?.wooValue).toBe("Woo long copy");
      expect(short?.differs).toBe(true);
      expect(short?.acceptAllowed).toBe(true);

      const planned = planWooHubFieldApplies({
        fields: diff.fields,
        choices: {
          marketing_description: "accept_woo",
          seo_description: "accept_woo",
        },
      });
      expect(planned.map((p) => p.field).sort()).toEqual([
        "marketing_description",
        "seo_description",
      ]);
    });

    it("allows Use Woo fill-empty on portal-owned subheader when Hub is blank", () => {
      const hub = hubBase({
        id: "1",
        globalSku: "FIN-X",
        productName: "X",
        subheaderText: null,
      });
      const woo = wooBase({
        wooProductId: 2,
        sku: "FIN-X",
        name: "X",
        subheaderText: 'Back Height: 31"',
      });
      const sub = computeWooHubRowDiffs({ hub, woo }).fields.find(
        (f) => f.field === "subheader_text",
      );
      expect(sub?.differs).toBe(true);
      expect(sub?.acceptAllowed).toBe(true);
      expect(WOO_HUB_TEXT_BACKFILL_FIELDS.has("subheader_text")).toBe(true);
    });

    it("blocks Use Woo on subheader when Hub already has Mia copy (portal-owned)", () => {
      const hub = hubBase({
        id: "1",
        globalSku: "FIN-X",
        productName: "X",
        subheaderText: "Hub callout",
      });
      const woo = wooBase({
        wooProductId: 2,
        sku: "FIN-X",
        name: "X",
        subheaderText: "Woo callout",
      });
      const sub = computeWooHubRowDiffs({ hub, woo }).fields.find(
        (f) => f.field === "subheader_text",
      );
      expect(sub?.differs).toBe(true);
      expect(sub?.acceptAllowed).toBe(false);
    });

    it("allows Use Woo on product video when Hub empty", () => {
      const hub = hubBase({
        id: "1",
        globalSku: "FIN-X",
        productName: "X",
        productVideoUrl: null,
      });
      const woo = wooBase({
        wooProductId: 3,
        sku: "FIN-X",
        name: "X",
        productVideoUrl: "https://cdn.example/product.mp4",
      });
      const video = computeWooHubRowDiffs({ hub, woo }).fields.find(
        (f) => f.field === "product_video_url",
      );
      expect(video?.acceptAllowed).toBe(true);
    });
  });

  describe("dimensions + ACF meta + sale price", () => {
    it("surfaces dimensions fill-empty Accept Woo only when Hub dims empty", () => {
      const emptyHub = hubBase({ id: "1", globalSku: "FIN-X", productName: "X" });
      const woo = wooBase({
        wooProductId: 1,
        sku: "FIN-X",
        name: "X",
        dimensionsSummary: "L72×W34×H30 in · 80 lb",
        lengthIn: 72,
        widthIn: 34,
        heightIn: 30,
        weightLb: 80,
      });
      const emptyDiff = computeWooHubRowDiffs({ hub: emptyHub, woo }).fields.find(
        (f) => f.field === "dimensions_summary",
      );
      expect(emptyDiff?.differs).toBe(true);
      expect(emptyDiff?.acceptAllowed).toBe(true);

      const filledHub = hubBase({
        id: "1",
        globalSku: "FIN-X",
        productName: "X",
        overallWidthIn: 72,
        overallDepthIn: 34,
        overallHeightIn: 30,
        netWeightLbs: 80,
      });
      const filledDiff = computeWooHubRowDiffs({
        hub: filledHub,
        woo: {
          ...woo,
          dimensionsSummary: "L70×W30×H28 in · 70 lb",
        },
      }).fields.find((f) => f.field === "dimensions_summary");
      expect(filledDiff?.differs).toBe(true);
      expect(filledDiff?.acceptAllowed).toBe(false);
    });

    it("round-trips dimensions summary parse for apply", () => {
      const summary = formatDimensionsSummary({
        lengthIn: 72,
        widthIn: 34,
        heightIn: 30,
        weightLb: 80,
      });
      expect(summary).toContain("L72");
      const parsed = parseDimensionsSummaryForApply(summary!);
      expect(parsed).toEqual({
        lengthIn: 72,
        widthIn: 34,
        heightIn: 30,
        weightLb: 80,
      });
    });

    it("marks ACF meta informational-only (never Accept Woo)", () => {
      const hub = hubBase({ id: "1", globalSku: "FIN-X", productName: "X" });
      const woo = wooBase({
        wooProductId: 1,
        sku: "FIN-X",
        name: "X",
        acfMetaSummary: "acf_dekton_swatches_json=[set]; dekton_sidearm_price=250",
      });
      const acf = computeWooHubRowDiffs({ hub, woo }).fields.find(
        (f) => f.field === "acf_meta_summary",
      );
      expect(acf?.differs).toBe(true);
      expect(acf?.acceptAllowed).toBe(false);
      const planned = planWooHubFieldApplies({
        fields: [acf!],
        choices: { acf_meta_summary: "accept_woo" },
      });
      expect(planned).toEqual([]);
    });

    it("diffs sale_price independently of aluminum_msrp SSOT", () => {
      const hub = hubBase({
        id: "1",
        globalSku: "FIN-X",
        productName: "X",
        aluminumMsrp: 4290,
        salePrice: null,
      });
      const woo = wooBase({
        wooProductId: 1,
        sku: "FIN-X",
        name: "X",
        regularPrice: 4290,
        salePrice: 3990,
      });
      const sale = computeWooHubRowDiffs({ hub, woo }).fields.find(
        (f) => f.field === "sale_price",
      );
      expect(sale?.differs).toBe(true);
      expect(sale?.ssotProtected).toBe(false);
      expect(sale?.acceptAllowed).toBe(true);
    });
  });

  describe("Woo REST parse for Hub vs Woo", () => {
    it("extracts description, short_description, sale_price, dims, subheader, video, ACF", () => {
      const snap = parseWooProductRowForDiff({
        id: 44,
        sku: "FIN-X",
        name: "X",
        slug: "x-slug",
        type: "simple",
        regular_price: "1000",
        sale_price: "900",
        description: "<p>Long</p>",
        short_description: "Short",
        stock_status: "instock",
        weight: "55",
        dimensions: { length: "72", width: "34", height: "30" },
        categories: [{ name: "Seating" }],
        attributes: [{ name: "Select Size", options: ['72" × 34"'] }],
        images: [
          { src: "https://cdn.example/a.jpg" },
          { src: "https://cdn.example/b.jpg" },
        ],
        meta_data: [
          { key: "_ccpatio_subheader_text", value: "Callout" },
          { key: "_ccpatio_product_video_url", value: "https://cdn.example/v.mp4" },
          { key: "acf_dekton_swatches_json", value: '[{"sku":"DKT-AURA"}]' },
          { key: "dekton_sidearm_price", value: "250" },
          { key: "_ccpatio_glb_url", value: "https://cdn.example/m.glb" },
        ],
      });
      expect(snap.description).toBe("<p>Long</p>");
      expect(snap.shortDescription).toBe("Short");
      expect(snap.salePrice).toBe(900);
      expect(snap.subheaderText).toBe("Callout");
      expect(snap.productVideoUrl).toBe("https://cdn.example/v.mp4");
      expect(snap.glbUrl).toBe("https://cdn.example/m.glb");
      expect(snap.dimensionsSummary).toContain("L72");
      expect(snap.acfMetaSummary).toContain("acf_dekton_swatches_json");
      expect(snap.categoriesSummary).toBe("Seating");
    });
  });

  describe("UI wiring", () => {
    it("Hub vs Woo modal always surfaces text backfill fields", () => {
      const views = read(
        "src/app/embed/admin/master-catalog/ecommerce/Phase1PortalViews.tsx",
      );
      expect(views).toContain("WOO_HUB_TEXT_BACKFILL_FIELDS");
      expect(views).toContain("dimensions_summary");
      expect(views).toContain("acf_meta_summary");
      expect(views).toContain("sale_price");
      expect(views).toContain("Use Woo");
      expect(views).toContain("empty Hub");
    });

    it("apply path writes new Accept Woo fields", () => {
      const src = read("src/server/ecommerce/woo-row-discrepancy.ts");
      expect(src).toContain('case "subheader_text"');
      expect(src).toContain('case "sale_price"');
      expect(src).toContain('case "product_video_url"');
      expect(src).toContain('case "dimensions_summary"');
      expect(src).toContain("listingSet.subheader_text");
      expect(src).toContain("listingSet.product_video_url");
    });
  });

  describe("SSOT invariants preserved", () => {
    it("never allows Accept Woo on sku; price remains SSOT-protected with accept allowed", () => {
      const diff = computeWooHubRowDiffs({
        hub: hubBase({
          id: "1",
          globalSku: "FIN-BRV-ARM-SOF-72X34",
          productName: "Sofa",
          aluminumMsrp: 4290,
        }),
        woo: wooBase({
          wooProductId: 1,
          sku: "OTHER-SKU",
          name: "Sofa",
          regularPrice: 100,
        }),
      });
      const sku = diff.fields.find((f) => f.field === "sku");
      const price = diff.fields.find((f) => f.field === "aluminum_msrp");
      expect(sku?.acceptAllowed).toBe(false);
      expect(price?.ssotProtected).toBe(true);
      expect(price?.defaultChoice).toBe("keep_hub");
      expect(price?.acceptAllowed).toBe(true);
    });

    const immutable: WooHubDiffField[] = [
      "sku",
      "stock_status",
      "category_attributes",
      "acf_meta_summary",
    ];
    it.each(immutable)("informational/immutable field %s is never planned for apply", (field) => {
      const row = {
        field,
        label: field,
        hubValue: null as string | null,
        wooValue: "x" as string,
        differs: true,
        defaultChoice: "keep_hub" as const,
        ssotProtected: field === "sku",
        acceptAllowed: false,
      };
      expect(
        planWooHubFieldApplies({
          fields: [row],
          choices: { [field]: "accept_woo" },
        }),
      ).toEqual([]);
    });
  });
});

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  pruneSingletonAxisAttributes,
  resolveFeedVariationAxes,
} from "@/server/ecommerce/website-families";
import { buildSurgicalWooPayload, type HubParentInput } from "@/server/woocommerce/woo-catalog-sync";

/** Seven audited singleton Select Size products (A0 matrix / WebsiteAudit). */
const SINGLETON_SIZE_PRODUCT_SLUGS = [
  "bravada-mini-loveseat",
  "bravada-double-chaise-lounge",
  "bravada-single-chaise-lounge",
  "ocean-mini-loveseat",
  "ocean-loveseat",
  "ocean-double-chaise-lounge",
  "t-table",
] as const;

const PLUGIN_ZIP = fs.readFileSync(
  path.join(process.cwd(), "src/server/shipping/woo-shipping-plugin-zip.ts"),
  "utf8",
);
const PULL_FEED = fs.readFileSync(
  path.join(process.cwd(), "src/server/ecommerce/woo-pull-feed.ts"),
  "utf8",
);
const CATALOG_SYNC = fs.readFileSync(
  path.join(process.cwd(), "src/server/woocommerce/woo-catalog-sync.ts"),
  "utf8",
);

function attrNames(payload: ReturnType<typeof buildSurgicalWooPayload>): string[] {
  return (payload.product.attributes as Array<{ name: string }>).map((a) => a.name);
}

describe("Phase A1 — singleton-axis-prune-and-repull", () => {
  it("pins the seven audited singleton Select Size products from the A0 matrix", () => {
    expect([...SINGLETON_SIZE_PRODUCT_SLUGS].sort()).toEqual(
      [
        "bravada-double-chaise-lounge",
        "bravada-mini-loveseat",
        "bravada-single-chaise-lounge",
        "ocean-double-chaise-lounge",
        "ocean-loveseat",
        "ocean-mini-loveseat",
        "t-table",
      ].sort(),
    );
  });

  it("resolveFeedVariationAxes emits Size/Facing/Configuration only when count >= 2", () => {
    const singleton = resolveFeedVariationAxes({
      axisMode: "size_only",
      sizeOptions: ['48" × 38"'],
      configurationOptions: ["Armless"],
      facingOptions: ["Left-Side Facing"],
    });
    expect(singleton.selectSizeOptions).toEqual([]);
    expect(singleton.selectConfigurationOptions).toEqual([]);
    expect(singleton.selectFacingOptions).toEqual([]);
    expect(singleton.emitSizeAttribute).toBe(false);
    expect(singleton.emitConfigurationAttribute).toBe(false);
    expect(singleton.emitFacingAttribute).toBe(false);

    const multiSize = resolveFeedVariationAxes({
      axisMode: "size_only",
      sizeOptions: ['72" × 34"', '84" × 34"', '96" × 34"'],
      configurationOptions: ["Armless"],
    });
    expect(multiSize.selectSizeOptions).toEqual(['72" × 34"', '84" × 34"', '96" × 34"']);
    expect(multiSize.emitSizeAttribute).toBe(true);
    expect(multiSize.selectConfigurationOptions).toEqual([]);

    const facingPair = resolveFeedVariationAxes({
      axisMode: "config_only",
      sizeOptions: ['84" × 34"'],
      configurationOptions: [],
      facingOptions: ["Left-Side Facing", "Right-Side Facing"],
    });
    expect(facingPair.emitSizeAttribute).toBe(false);
    expect(facingPair.selectFacingOptions).toEqual([
      "Left-Side Facing",
      "Right-Side Facing",
    ]);
    expect(facingPair.emitFacingAttribute).toBe(true);

    const configPair = resolveFeedVariationAxes({
      axisMode: "config_only",
      sizeOptions: ['48" × 38"'],
      configurationOptions: ["With Arms", "Armless"],
      facingOptions: [],
    });
    expect(configPair.emitSizeAttribute).toBe(false);
    expect(configPair.selectConfigurationOptions).toEqual(["With Arms", "Armless"]);
    expect(configPair.emitConfigurationAttribute).toBe(true);
  });

  it("pruneSingletonAxisAttributes deletes leftover singleton Select Size but keeps multi-option axes", () => {
    const existing = [
      { name: "Select Size", options: ['48" × 38"'] },
      { name: "Select Facing", options: ["Left-Side Facing", "Right-Side Facing"] },
      { name: "Select Configuration", options: ["With Arms"] },
      { name: "Overall Dimensions", options: ['48" × 38" × 33"'] },
    ];
    const pruned = pruneSingletonAxisAttributes(existing, {
      selectSizeOptions: [], // singleton → delete
      selectFacingOptions: ["Left-Side Facing", "Right-Side Facing"],
      selectConfigurationOptions: [], // singleton config → delete
    });
    const names = pruned.map((a) => a.name);
    expect(names).not.toContain("Select Size");
    expect(names).not.toContain("Select Configuration");
    expect(names).toContain("Select Facing");
    expect(names).toContain("Overall Dimensions");
  });

  it("surgical Hub→Woo sync omits singleton Select Size on parent and variations", () => {
    const parent: HubParentInput = {
      name: "Bravada Mini Loveseat",
      sku: "FIN-BRV-MIN-LOV-PARENT",
      status: "publish",
      productType: "variable",
      variations: [
        {
          sku: "FIN-BRV-MIN-LOV-48X38-ARM",
          regularPrice: 2930,
          weightLb: 80,
          lengthIn: 48,
          widthIn: 38,
          heightIn: 33,
          sizeLabel: '48" × 38"',
          configLabel: "With Arms",
          facing: null,
        },
        {
          sku: "FIN-BRV-MIN-LOV-48X38-ARML",
          regularPrice: 2790,
          weightLb: 75,
          lengthIn: 48,
          widthIn: 38,
          heightIn: 33,
          sizeLabel: '48" × 38"',
          configLabel: "Armless",
          facing: null,
        },
      ],
    };
    const built = buildSurgicalWooPayload(parent, {
      weightUnit: "lb",
      dimensionUnit: "in",
    });
    const names = attrNames(built);
    expect(names).not.toContain("Select Size");
    expect(names).toContain("Select Configuration");

    const createAttrs = built.variationBatch.create as Array<{
      attributes: Array<{ name: string; option?: string }>;
    }>;
    expect(createAttrs.length).toBe(2);
    for (const row of createAttrs) {
      const varNames = row.attributes.map((a) => a.name);
      expect(varNames).not.toContain("Select Size");
      expect(varNames).toContain("Select Configuration");
    }
  });

  it("surgical sync keeps multi-size Select Size and 2-option Facing intact", () => {
    const sofa: HubParentInput = {
      name: "Bravada Armless Sofa",
      sku: "FIN-BRV-ARM-SOF-PARENT",
      status: "publish",
      productType: "variable",
      variations: [
        {
          sku: "FIN-BRV-ARM-SOF-72X34",
          regularPrice: 2000,
          weightLb: 120,
          lengthIn: 72,
          widthIn: 34,
          heightIn: 31,
          sizeLabel: '72" × 34"',
          configLabel: "Armless",
          facing: null,
        },
        {
          sku: "FIN-BRV-ARM-SOF-96X34",
          regularPrice: 2400,
          weightLb: 140,
          lengthIn: 96,
          widthIn: 34,
          heightIn: 31,
          sizeLabel: '96" × 34"',
          configLabel: "Armless",
          facing: null,
        },
      ],
    };
    const sofaBuilt = buildSurgicalWooPayload(sofa, {
      weightUnit: "lb",
      dimensionUnit: "in",
    });
    expect(attrNames(sofaBuilt)).toContain("Select Size");
    expect(attrNames(sofaBuilt)).not.toContain("Select Configuration");

    const corner: HubParentInput = {
      name: "Bravada Corner Chaise",
      sku: "FIN-BRV-COR-SOF-PARENT",
      status: "publish",
      productType: "variable",
      globalAttributeIds: { "Select Facing": 12, "Select Size": 11 },
      variations: [
        {
          sku: "FIN-BRV-COR-SOF-84X34-LS",
          regularPrice: 4200,
          weightLb: 120,
          lengthIn: 84,
          widthIn: 34,
          heightIn: 28,
          sizeLabel: '84" × 34"',
          facing: "Left-Side Facing",
        },
        {
          sku: "FIN-BRV-COR-SOF-84X34-RS",
          regularPrice: 4200,
          weightLb: 120,
          lengthIn: 84,
          widthIn: 34,
          heightIn: 28,
          sizeLabel: '84" × 34"',
          facing: "Right-Side Facing",
        },
      ],
    };
    const cornerBuilt = buildSurgicalWooPayload(corner, {
      weightUnit: "lb",
      dimensionUnit: "in",
    });
    const names = attrNames(cornerBuilt);
    expect(names).not.toContain("Select Size");
    expect(names).toContain("Select Facing");
  });

  it("pull-feed emits prunedSingletonAxes and strips suppressed variation labels", () => {
    expect(PULL_FEED).toContain("prunedSingletonAxes");
    expect(PULL_FEED).toContain("pruneSingletonAxisAttributes");
    expect(PULL_FEED).toContain("emitFacingAttribute");
    expect(PULL_FEED).toMatch(/sizeLabel:\s*null/);
    expect(PULL_FEED).toMatch(/facing:\s*null/);
  });

  it("WP pull handler always set_attributes and clears suppressed axis term bindings", () => {
    expect(PLUGIN_ZIP).toContain(
      "ALWAYS set_attributes (even empty) so leftover singleton Select Size",
    );
    expect(PLUGIN_ZIP).toMatch(/\$product->set_attributes\(\s*\$attrs\s*\)/);
    expect(PLUGIN_ZIP).not.toMatch(
      /if\s*\(\s*!\s*empty\(\s*\$attrs\s*\)\s*\)\s*\{\s*\$product->set_attributes/,
    );
    expect(PLUGIN_ZIP).toContain("Actively clear taxonomy term bindings for suppressed singleton axes");
    expect(PLUGIN_ZIP).toContain("count( $size_opts ) < 2");
    expect(PLUGIN_ZIP).toContain(
      "Always set variation attributes (even empty) so singleton",
    );
    expect(PLUGIN_ZIP).toMatch(/\$variation->set_attributes\(\s*\$vattrs\s*\)/);
    expect(PLUGIN_ZIP).toContain("count( $size_opts ) >= 2");
    expect(PLUGIN_ZIP).toContain("count( $face_opts ) >= 2");
    expect(PLUGIN_ZIP).toContain("count( $conf_opts ) >= 2");
  });

  it("surgical sync gates variation attrs with emitSizeAttribute / emitFacingAttribute", () => {
    expect(CATALOG_SYNC).toContain("axes.emitSizeAttribute && variation.sizeLabel");
    expect(CATALOG_SYNC).toContain("axes.emitFacingAttribute && variation.facing");
    expect(CATALOG_SYNC).toContain(
      "axes.emitConfigurationAttribute && variation.configLabel",
    );
  });
});
